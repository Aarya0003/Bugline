import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../worker/src/env";
import worker from "../worker/src/index";
import { SEED_PLAN } from "../worker/src/core/seed";
import { createD1, testCtx } from "./helpers/d1";

const env: Env = { DB: createD1(), AI_ENABLED: "false", APP_ENV: "test", ADMIN_TOKEN: "test-admin-token" };

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await worker.fetch(
    new Request(`http://tracemind.test${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env,
    testCtx(),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* SSE / text */
  }
  return { status: res.status, json, text, headers: res.headers };
}

beforeAll(async () => {
  for (let i = 0; i < 20; i++) {
    const r = await call("POST", "/api/bootstrap");
    expect(r.status).toBe(200);
    if (r.json.done) return;
  }
  throw new Error("seeding did not complete");
});

describe("bootstrap & health", () => {
  it("reports healthy DB, disabled AI and completed seeding", async () => {
    const r = await call("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, db: true, ai: { enabled: false }, adminResetEnabled: true });
    expect(r.json.seededAt).toBeGreaterThan(0);
  });
  it("seeding is idempotent", async () => {
    const r = await call("POST", "/api/bootstrap");
    expect(r.json.done).toBe(true);
    const list = await call("GET", "/api/incidents?limit=100");
    expect(list.json.total).toBe(SEED_PLAN.length);
  });
  it("serves an OpenAPI document and JSON 404s", async () => {
    expect((await call("GET", "/api/openapi.json")).json.openapi).toBe("3.1.0");
    const nf = await call("GET", "/api/nope");
    expect(nf.status).toBe(404);
    expect(nf.json.error).toContain("No route");
  });
});

describe("incident data retrieval", () => {
  it("overview has totals, MTTR, severity distribution, activity and service health", async () => {
    const r = await call("GET", "/api/overview");
    expect(r.status).toBe(200);
    const o = r.json;
    expect(o.totals.total).toBe(SEED_PLAN.length);
    expect(o.totals.resolved).toBe(SEED_PLAN.filter((s) => s.status === "resolved").length);
    expect(o.totals.active).toBe(2);
    expect(o.totals.mttrMinutes).toBeGreaterThan(10);
    expect(o.totals.accuracy).toBe(100);
    expect(Object.values(o.severity as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(SEED_PLAN.length);
    expect(o.activity).toHaveLength(14);
    expect(o.services).toHaveLength(6);
    expect(o.services.some((s: any) => s.health !== "healthy")).toBe(true);
  });
  it("filters and searches incidents", async () => {
    const active = await call("GET", "/api/incidents?status=active");
    expect(active.json.items.every((i: any) => i.status !== "resolved")).toBe(true);
    const resolved = await call("GET", "/api/incidents?status=resolved&limit=3");
    expect(resolved.json.items).toHaveLength(3);
    expect(resolved.json.total).toBe(9);
    const sev = await call("GET", "/api/incidents?severity=critical");
    expect(sev.json.items.every((i: any) => i.severity === "critical")).toBe(true);
    const search = await call("GET", "/api/incidents?q=api-gateway");
    expect(search.json.total).toBeGreaterThan(0);
    const bySvc = await call("GET", "/api/incidents?service=redis-cache");
    expect(bySvc.json.items.every((i: any) => i.affectedServices.includes("redis-cache"))).toBe(true);
  });
  it("validates query parameters", async () => {
    expect((await call("GET", "/api/incidents?severity=apocalyptic")).status).toBe(400);
    expect((await call("GET", "/api/incidents?limit=5000")).status).toBe(400);
    expect((await call("GET", "/api/incidents/DROP-TABLE")).status).toBe(400);
    expect((await call("GET", "/api/incidents/INC-999999")).status).toBe(404);
  });
  it("returns incident detail with timeline, deployments and scoped telemetry", async () => {
    const list = await call("GET", "/api/incidents?status=open");
    const id = list.json.items[0].id;
    const d = await call("GET", `/api/incidents/${id}`);
    expect(d.json.incident.id).toBe(id);
    expect(d.json.events.some((e: any) => e.type === "detected")).toBe(true);
    expect(d.json.events.some((e: any) => e.type === "alert")).toBe(true);
    expect(d.json.deployments.length).toBeGreaterThan(0);
    for (const type of ["logs", "metrics", "traces", "deployments"]) {
      const t = await call("GET", `/api/incidents/${id}/telemetry?type=${type}`);
      expect(t.status).toBe(200);
      expect(t.json.items.length, type).toBeGreaterThan(0);
    }
  });
});

describe("scenario replay → investigation → remediation (end to end)", () => {
  let incidentId = "";

  it("rejects unknown scenarios", async () => {
    expect((await call("POST", "/api/scenarios/meteor-strike/trigger", {})).status).toBe(404);
  });

  it("triggers a scenario that the detector turns into an incident", async () => {
    const r = await call("POST", "/api/scenarios/db-latency-spike/trigger", { seed: 4242 });
    expect(r.status).toBe(201);
    expect(r.json.incident.status).toBe("open");
    expect(r.json.incident.affectedServices).toContain("postgres-primary");
    incidentId = r.json.incident.id;
  });

  it("streams real investigation events over SSE and persists the report", async () => {
    const r = await call("POST", `/api/incidents/${incidentId}/investigations`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/event-stream");
    const events = r.text
      .split("\n\n")
      .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
      .filter(Boolean)
      .map((l) => JSON.parse(l!.slice(6)));
    expect(events[0].type).toBe("started");
    const final = events.find((e) => e.type === "report");
    expect(final.report.status).toBe("completed");
    expect(final.report.hypotheses[0].service).toBe("postgres-primary");
    expect(final.report.evaluation.topMatched).toBe(true);
    expect(events.filter((e) => e.type === "step").length).toBeGreaterThanOrEqual(18);

    const inc = await call("GET", `/api/incidents/${incidentId}`);
    expect(inc.json.incident.status).toBe("identified");
    expect(inc.json.incident.lastInvestigation.topService).toBe("postgres-primary");
    const history = await call("GET", `/api/investigations?q=${incidentId}`);
    expect(history.json.items[0].matchedGroundTruth).toBe(true);
    const full = await call("GET", `/api/investigations/${history.json.items[0].id}`);
    expect(full.json.report.findings.length).toBeGreaterThan(5);
  });

  it("requires approval with typed confirmation before simulated execution", async () => {
    const list = await call("GET", `/api/incidents/${incidentId}/remediations`);
    const actions = list.json.items as any[];
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((a) => a.status === "proposed")).toBe(true);
    const kill = actions.find((a) => a.kind === "kill_query");
    expect(kill.risk).toBe("high");

    expect((await call("POST", `/api/remediations/${kill.id}/execute`, { actor: "sam" })).status).toBe(409);
    expect((await call("POST", `/api/remediations/${kill.id}/approve`, { approver: "sam", confirm: "yes" })).status).toBe(400);
    expect((await call("POST", `/api/remediations/${kill.id}/approve`, { approver: "", confirm: kill.id })).status).toBe(400);
    const ok = await call("POST", `/api/remediations/${kill.id}/approve`, { approver: "sam", confirm: kill.id });
    expect(ok.json.action.status).toBe("approved");
    expect((await call("POST", `/api/remediations/${kill.id}/approve`, { approver: "sam", confirm: kill.id })).status).toBe(409);

    const ex = await call("POST", `/api/remediations/${kill.id}/execute`, { actor: "sam" });
    expect(ex.status).toBe(200);
    expect(ex.json.action.status).toBe("executed");
    expect(ex.json.action.result).toContain("SIMULATED");
    expect(ex.json.mitigated).toBe(true);
    const inc = await call("GET", `/api/incidents/${incidentId}`);
    expect(inc.json.incident.status).toBe("mitigated");

    const inspect = actions.find((a) => a.kind === "inspect_db");
    const rej = await call("POST", `/api/remediations/${inspect.id}/reject`, { actor: "sam", reason: "not needed" });
    expect(rej.json.action.status).toBe("rejected");
  });

  it("updates status with validated transitions", async () => {
    expect((await call("PATCH", `/api/incidents/${incidentId}/status`, { status: "exploded" })).status).toBe(400);
    expect((await call("PATCH", `/api/incidents/${incidentId}/status`, { status: "open" })).status).toBe(409);
    const ok = await call("PATCH", `/api/incidents/${incidentId}/status`, { status: "resolved", actor: "sam", note: "index added" });
    expect(ok.status).toBe(200);
    expect(ok.json.incident.status).toBe("resolved");
    expect(ok.json.incident.resolvedAt).toBeGreaterThan(0);
    const reopen = await call("PATCH", `/api/incidents/${incidentId}/status`, { status: "open" });
    expect(reopen.json.incident.resolvedAt).toBeNull();
    const notes = await call("POST", `/api/incidents/${incidentId}/notes`, { message: "Paged DBA on-call", actor: "sam" });
    expect(notes.status).toBe(201);
    expect(notes.json.events.at(-1).message).toBe("Paged DBA on-call");
  });

  it("returns JSON reports with ?stream=false for all three scenarios", async () => {
    for (const [key, svc] of [["bad-deploy", "payment-service"], ["cache-failure", "redis-cache"]] as const) {
      const t = await call("POST", `/api/scenarios/${key}/trigger`, {});
      const r = await call("POST", `/api/incidents/${t.json.incident.id}/investigations?stream=false`);
      expect(r.status).toBe(201);
      expect(r.json.report.hypotheses[0].service).toBe(svc);
      expect(r.json.report.engine).toBe("rule-based");
    }
  });
});

describe("telemetry explorer API", () => {
  it("lists streams, searches logs, fetches metrics, traces and deployments", async () => {
    const streams = await call("GET", "/api/telemetry/streams");
    const run = streams.json.items[0].runId;
    const logs = await call("GET", `/api/telemetry/logs?run=${run}&level=error&limit=20`);
    expect(logs.json.items.every((l: any) => l.level === "error")).toBe(true);
    const search = await call("GET", `/api/telemetry/logs?q=ECONNREFUSED`);
    expect(search.json.items.every((l: any) => l.message.includes("ECONNREFUSED"))).toBe(true);
    expect((await call("GET", "/api/telemetry/metrics")).status).toBe(400);
    const metrics = await call("GET", `/api/telemetry/metrics?run=${run}&service=api-gateway`);
    expect(metrics.json.items.length).toBe(4);
    const traces = await call("GET", `/api/telemetry/traces?run=${run}&status=error`);
    expect(traces.json.items.every((t: any) => t.errorCount > 0)).toBe(true);
    const trace = await call("GET", `/api/telemetry/traces/${traces.json.items[0].traceId}`);
    expect(trace.json.spans.length).toBe(traces.json.items[0].spanCount);
    expect((await call("GET", "/api/telemetry/traces/not-hex!")).status).toBe(400);
    const deps = await call("GET", "/api/telemetry/deployments?service=payment-service");
    expect(deps.json.items.every((d: any) => d.service === "payment-service")).toBe(true);
    const svc = await call("GET", "/api/services");
    expect(svc.json.dependencies.length).toBe(9);
  });
});

describe("security", () => {
  it("rejects cross-origin state-changing requests", async () => {
    const r = await call("POST", "/api/scenarios/bad-deploy/trigger", {}, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });
  it("sets security headers", async () => {
    const r = await call("GET", "/api/health");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("rejects malformed JSON bodies", async () => {
    const res = await worker.fetch(new Request("http://tracemind.test/api/incidents/INC-1001/status", { method: "PATCH", body: "{not json" }), env, testCtx());
    expect(res.status).toBe(400);
  });
  it("protects admin reset with a bearer token", async () => {
    expect((await call("POST", "/api/admin/reset")).status).toBe(401);
    expect((await call("POST", "/api/admin/reset", undefined, { authorization: "Bearer wrong" })).status).toBe(401);
    const disabled = await worker.fetch(new Request("http://x/api/admin/reset", { method: "POST" }), { ...env, ADMIN_TOKEN: undefined }, testCtx());
    expect(disabled.status).toBe(403);
    const ok = await call("POST", "/api/admin/reset", undefined, { authorization: "Bearer test-admin-token" });
    expect(ok.status).toBe(200);
    expect((await call("GET", "/api/incidents")).json.total).toBe(0);
  });
});
