import { Hono } from "hono";
import { z } from "zod";
import type { HealthInfo, Incident, IncidentStatus, Overview, ServiceHealth, Severity } from "../../../shared/types";
import { SEVERITIES, INCIDENT_STATUSES } from "../../../shared/types";
import { createSimulatedIncident } from "../core/incidents";
import { resolveAi } from "../core/investigations";
import * as remediation from "../core/remediation";
import { resetAll, seedStatus, seedStep } from "../core/seed";
import * as repo from "../db/repo";
import { APP_VERSION, type Env } from "../env";
import { HttpError, parseJson, parseQuery } from "../lib/http";
import { randomId, randomSeed } from "../lib/ids";
import { SCENARIO_KEYS, listScenarios } from "../simulation/scenarios";

export const misc = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// Health / bootstrap / overview
// ---------------------------------------------------------------------------

misc.get("/health", async (c) => {
  let db = false;
  let seededAt: number | null = null;
  try {
    seededAt = (await seedStatus(c.env.DB)).seededAt;
    db = true;
  } catch {
    db = false;
  }
  const ai = resolveAi(c.env);
  const body: HealthInfo = {
    ok: db,
    version: APP_VERSION,
    env: c.env.APP_ENV ?? "development",
    db,
    ai: { bound: Boolean(c.env.AI), enabled: Boolean(ai.ai), model: ai.model },
    adminResetEnabled: Boolean(c.env.ADMIN_TOKEN),
    seededAt,
  };
  return c.json(body, db ? 200 : 503);
});

misc.post("/bootstrap", async (c) => c.json(await seedStep(c.env)));

misc.get("/overview", async (c) => {
  const db = c.env.DB;
  const { results } = await db.prepare("SELECT * FROM incidents ORDER BY detected_at DESC LIMIT 500").all<Record<string, unknown>>();
  const all = results.map(repo.mapIncident);
  const resolved = all.filter((i) => i.status === "resolved" && i.resolvedAt);
  const mttr = resolved.length ? resolved.reduce((a, i) => a + (i.resolvedAt! - i.detectedAt), 0) / resolved.length / 60_000 : null;
  const inv = await db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN matched_ground_truth = 1 THEN 1 ELSE 0 END) AS hit, SUM(CASE WHEN matched_ground_truth IS NOT NULL THEN 1 ELSE 0 END) AS evaluated FROM investigations WHERE status = 'completed'").first<{ n: number; hit: number; evaluated: number }>();
  const severity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>;
  const status = Object.fromEntries(INCIDENT_STATUSES.map((s) => [s, 0])) as Record<IncidentStatus, number>;
  for (const i of all) {
    severity[i.severity]++;
    status[i.status]++;
  }
  const dayKey = (ts: number) => new Date(ts).toISOString().slice(0, 10);
  const activity: Overview["activity"] = [];
  for (let d = 13; d >= 0; d--) activity.push({ day: dayKey(Date.now() - d * 86_400_000), opened: 0, resolved: 0 });
  const byDay = new Map(activity.map((a) => [a.day, a]));
  for (const i of all) {
    const o = byDay.get(dayKey(i.detectedAt));
    if (o) o.opened++;
    if (i.resolvedAt) {
      const r = byDay.get(dayKey(i.resolvedAt));
      if (r) r.resolved++;
    }
  }
  const recent = all.slice(0, 6);
  await repo.attachLastInvestigation(db, recent);
  const body: Overview = {
    totals: {
      total: all.length,
      active: all.filter((i) => i.status !== "resolved").length,
      resolved: resolved.length,
      mttrMinutes: mttr === null ? null : Math.round(mttr),
      investigations: inv?.n ?? 0,
      accuracy: inv && inv.evaluated ? Math.round((inv.hit / inv.evaluated) * 1000) / 10 : null,
    },
    severity,
    status,
    activity,
    services: await serviceHealth(db, all),
    recent,
  };
  return c.json(body);
});

async function serviceHealth(db: D1Database, incidents: Incident[]): Promise<ServiceHealth[]> {
  const services = await repo.listServices(db);
  const active = incidents.filter((i) => i.status !== "resolved");
  await repo.attachLastInvestigation(db, active);
  const baseline = await repo.latestSeriesPerService(db);
  // Metrics for impacted services come from the telemetry stream of the most recent active incident affecting them.
  const runs = [...new Set(active.sort((a, b) => b.detectedAt - a.detectedAt).map((i) => i.runId).filter(Boolean) as string[])].slice(0, 5);
  const runSeries = new Map<string, Awaited<ReturnType<typeof repo.querySeries>>>();
  await Promise.all(runs.map(async (r) => runSeries.set(r, await repo.querySeries(db, { runId: r }))));
  return services.map((s) => {
    const affecting = active.filter((i) => i.affectedServices.includes(s.id) || i.lastInvestigation?.topService === s.id);
    // "down" = suspected root cause of an unmitigated incident; "degraded" = otherwise impacted.
    const isRoot = active.some((i) => i.status !== "mitigated" && i.lastInvestigation?.topService === s.id && (i.lastInvestigation?.topConfidence ?? 0) >= 0.5);
    const health: ServiceHealth["health"] = isRoot ? "down" : affecting.some((i) => i.status !== "mitigated") ? "degraded" : "healthy";
    const source = health === "healthy" ? null : affecting.find((i) => i.runId && runSeries.has(i.runId))?.runId;
    const pick = (metric: string) => {
      if (source) {
        const m = runSeries.get(source)!.find((x) => x.service === s.id && x.metric === metric);
        // Peak of the last 10 samples: the current incident state of this service.
        if (m && m.points.length) return Math.max(...m.points.slice(-10).map((v) => (metric === "hit_ratio" ? -v : v))) * (metric === "hit_ratio" ? -1 : 1);
      }
      const b = baseline.find((x) => x.service === s.id && x.metric === metric);
      return b && b.points.length ? b.points[0] : null;
    };
    return { ...s, health, activeIncidents: affecting.length, errorRate: pick("error_rate"), latencyP95: pick("latency_p95"), requestRate: pick("request_rate") };
  });
}

// ---------------------------------------------------------------------------
// Services & topology
// ---------------------------------------------------------------------------

misc.get("/services", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM incidents WHERE status <> 'resolved'").all<Record<string, unknown>>();
  const [services, dependencies] = await Promise.all([serviceHealth(c.env.DB, results.map(repo.mapIncident)), repo.listDependencies(c.env.DB)]);
  return c.json({ services, dependencies });
});

// ---------------------------------------------------------------------------
// Telemetry explorer
// ---------------------------------------------------------------------------

const tsParam = z.coerce.number().int().min(0).max(8_640_000_000_000_000).optional();
const common = { run: z.string().max(80).regex(/^[\w-]+$/).optional(), service: z.string().max(64).optional(), from: tsParam, to: tsParam };

misc.get("/telemetry/logs", async (c) => {
  const q = parseQuery(c, z.object({ ...common, level: z.enum(["debug", "info", "warn", "error"]).optional(), q: z.string().trim().max(120).optional(), limit: z.coerce.number().int().min(1).max(500).default(200), offset: z.coerce.number().int().min(0).default(0) }));
  return c.json(await repo.queryLogs(c.env.DB, { runId: q.run, service: q.service, from: q.from, to: q.to, level: q.level, search: q.q, limit: q.limit, offset: q.offset }));
});

misc.get("/telemetry/metrics", async (c) => {
  const q = parseQuery(c, z.object({ ...common, metric: z.string().max(64).optional() }));
  if (!q.run) throw new HttpError(400, "`run` is required for metrics (series are stored per telemetry stream)");
  return c.json({ items: await repo.querySeries(c.env.DB, { runId: q.run, service: q.service, metric: q.metric }) });
});

misc.get("/telemetry/traces", async (c) => {
  const q = parseQuery(c, z.object({ ...common, status: z.enum(["ok", "error"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(60) }));
  return c.json({ items: await repo.listTraceSummaries(c.env.DB, { runId: q.run, service: q.service, from: q.from, to: q.to, status: q.status, limit: q.limit }) });
});

misc.get("/telemetry/traces/:traceId", async (c) => {
  const traceId = c.req.param("traceId");
  if (!/^[0-9a-f]{8,32}$/.test(traceId)) throw new HttpError(400, "Invalid trace id");
  const spans = await repo.getTrace(c.env.DB, traceId);
  if (!spans.length) throw new HttpError(404, "Trace not found");
  return c.json({ traceId, spans });
});

misc.get("/telemetry/deployments", async (c) => {
  const q = parseQuery(c, z.object({ ...common, limit: z.coerce.number().int().min(1).max(200).default(100) }));
  return c.json({ items: await repo.queryDeployments(c.env.DB, { runId: q.run, service: q.service, from: q.from, to: q.to, limit: q.limit }) });
});

misc.get("/telemetry/streams", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT r.id, r.scenario, r.anchor_ts, i.id AS incident_id, i.title FROM simulation_runs r LEFT JOIN incidents i ON i.run_id = r.id ORDER BY r.anchor_ts DESC LIMIT 100").all<Record<string, unknown>>();
  return c.json({ items: results.map((r) => ({ runId: r.id, scenario: r.scenario, anchorTs: r.anchor_ts, incidentId: r.incident_id ?? null, title: r.title ?? null })) });
});

// ---------------------------------------------------------------------------
// Investigations (history)
// ---------------------------------------------------------------------------

misc.get("/investigations", async (c) => {
  const q = parseQuery(c, z.object({ q: z.string().trim().max(100).optional(), engine: z.enum(["ai-assisted", "rule-based"]).optional(), matched: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), offset: z.coerce.number().int().min(0).default(0) }));
  return c.json(await repo.listInvestigations(c.env.DB, { q: q.q, engine: q.engine, matched: q.matched === undefined ? undefined : q.matched === "true", limit: q.limit, offset: q.offset }));
});

misc.get("/investigations/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^inv_[0-9a-z]{6,20}$/.test(id)) throw new HttpError(400, "Invalid investigation id");
  const report = await repo.getInvestigation(c.env.DB, id);
  if (!report) throw new HttpError(404, "Investigation not found");
  return c.json({ report });
});

// ---------------------------------------------------------------------------
// Remediation (human-in-the-loop, simulated execution)
// ---------------------------------------------------------------------------

const actionId = (raw: string) => {
  if (!/^inv_[0-9a-z]{6,20}-r\d{1,2}$/.test(raw)) throw new HttpError(400, "Invalid remediation action id");
  return raw;
};
const actor = z.string().trim().min(2).max(64);

misc.post("/remediations/:id/approve", async (c) => {
  const body = await parseJson(c, z.object({ approver: actor, confirm: z.string().max(80) }));
  return c.json({ action: await remediation.approve(c.env.DB, actionId(c.req.param("id")), body.approver, body.confirm) });
});
misc.post("/remediations/:id/reject", async (c) => {
  const body = await parseJson(c, z.object({ actor, reason: z.string().trim().max(300).optional() }));
  return c.json({ action: await remediation.reject(c.env.DB, actionId(c.req.param("id")), body.actor, body.reason) });
});
misc.post("/remediations/:id/execute", async (c) => {
  const body = await parseJson(c, z.object({ actor }));
  return c.json(await remediation.executeSimulated(c.env.DB, actionId(c.req.param("id")), body.actor));
});

// ---------------------------------------------------------------------------
// Scenarios (simulated incident replay)
// ---------------------------------------------------------------------------

export const TRIGGER_LIMIT_PER_HOUR = 30;
export const KEEP_USER_RUNS = 40;

misc.get("/scenarios", (c) => c.json({ items: listScenarios() }));

misc.post("/scenarios/:key/trigger", async (c) => {
  const key = c.req.param("key");
  if (!(SCENARIO_KEYS as string[]).includes(key)) throw new HttpError(404, `Unknown scenario ${key}. Available: ${SCENARIO_KEYS.join(", ")}`);
  const body = await parseJson(c, z.object({ seed: z.number().int().min(0).max(1_000_000_000).optional() }));
  const db = c.env.DB;
  const recent = await repo.countRecentRuns(db, Date.now() - 3600_000);
  if (recent >= TRIGGER_LIMIT_PER_HOUR) throw new HttpError(429, `Simulation limit reached (${TRIGGER_LIMIT_PER_HOUR} replays per hour across all users). Try again later.`);
  const seed = body.seed ?? randomSeed();
  const incident = await createSimulatedIncident(db, key as never, { runId: randomId("run"), seed, anchorTs: Date.now(), actor: "scenario-replay" });
  c.executionCtx.waitUntil(repo.pruneRuns(db, KEEP_USER_RUNS).catch(() => 0));
  return c.json({ incident, seed }, 201);
});

// ---------------------------------------------------------------------------
// Admin (token-protected)
// ---------------------------------------------------------------------------

function timingSafeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

misc.post("/admin/reset", async (c) => {
  if (!c.env.ADMIN_TOKEN) throw new HttpError(403, "Reset is disabled: no ADMIN_TOKEN secret is configured");
  const header = c.req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !timingSafeEqual(token, c.env.ADMIN_TOKEN)) throw new HttpError(401, "Invalid admin token");
  await resetAll(c.env);
  return c.json({ ok: true, message: "All data deleted. Call POST /api/bootstrap to re-seed demo data." });
});
