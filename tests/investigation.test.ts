import { describe, expect, it } from "vitest";
import type { InvestigationEvent, ScenarioKey } from "../shared/types";
import { investigate } from "../worker/src/investigation/engine";
import { SCENARIOS, SCENARIO_KEYS } from "../worker/src/simulation/scenarios";
import { simulateIncident, toInvestigationInput } from "../worker/src/simulation/pipeline";

const ANCHOR = Date.UTC(2026, 10, 30, 12, 0, 0);

async function run(scenario: ScenarioKey, seed: number) {
  const sim = simulateIncident(scenario, `t-${scenario}-${seed}`, seed, ANCHOR);
  const events: InvestigationEvent[] = [];
  const report = await investigate({
    investigationId: "inv_test",
    incidentId: "INC-1",
    loadInput: async () => toInvestigationInput(sim),
    groundTruth: sim.groundTruth,
    aiUnavailableReason: "test: rule-based",
    onEvent: (e) => void events.push(e),
  });
  return { sim, report, events };
}

describe.each(SCENARIO_KEYS)("ground-truth evaluation: %s", (scenario) => {
  const truth = SCENARIOS[scenario].groundTruth;

  it("ranks the known root cause first across 20 seeds", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { report } = await run(scenario, seed * 104729);
      expect(report.status).toBe("completed");
      expect(report.evaluation?.topMatched, `seed ${seed}: got ${report.hypotheses[0]?.category}/${report.hypotheses[0]?.service}`).toBe(true);
      expect(report.hypotheses[0].category).toBe(truth.category);
      expect(report.hypotheses[0].service).toBe(truth.service);
      expect(report.hypotheses[0].confidence).toBeGreaterThanOrEqual(0.5);
    }
  });

  it("backs every hypothesis with evidence that exists in the report", async () => {
    const { report } = await run(scenario, 42);
    const ids = new Set(report.findings.map((f) => f.id));
    expect(report.hypotheses.length).toBeGreaterThan(0);
    for (const h of report.hypotheses) {
      expect(h.supportingEvidence.length).toBeGreaterThan(0);
      for (const e of [...h.supportingEvidence, ...h.contradictoryEvidence]) {
        expect(ids.has(e.findingId), `${h.id} cites unknown ${e.findingId}`).toBe(true);
        expect(e.reason.length).toBeGreaterThan(5);
      }
      expect(h.nextSteps.length).toBeGreaterThan(0);
      expect(h.affectedServices[0]).toBe(h.service);
      expect(h.confidence).toBeGreaterThan(0);
      expect(h.confidence).toBeLessThanOrEqual(0.95);
    }
    // Ranks are dense and ordered by confidence.
    report.hypotheses.forEach((h, i) => expect(h.rank).toBe(i + 1));
    for (let i = 1; i < report.hypotheses.length; i++) expect(report.hypotheses[i - 1].confidence).toBeGreaterThanOrEqual(report.hypotheses[i].confidence);
  });

  it("runs every investigator step and reports what it inspected", async () => {
    const { report, events } = await run(scenario, 7);
    for (const step of report.steps) {
      if (step.key === "ai") expect(step.status).toBe("skipped");
      else {
        expect(step.status, step.key).toBe("completed");
        expect(step.sourcesInspected.length, step.key).toBeGreaterThan(0);
        expect(step.summary.length).toBeGreaterThan(0);
      }
    }
    expect(report.engine).toBe("rule-based");
    expect(report.aiNote).toContain("rule-based");
    // Streaming events mirror real processing: started → step running/completed pairs → findings → report.
    expect(events[0].type).toBe("started");
    expect(events.at(-1)?.type).toBe("report");
    const stepEvents = events.filter((e) => e.type === "step");
    expect(stepEvents.length).toBe(report.steps.length * 2);
    expect(events.filter((e) => e.type === "finding").length).toBe(report.findings.length);
  });

  it("correlates events chronologically and rules out alternatives", async () => {
    const { report } = await run(scenario, 11);
    const ts = report.correlatedEvents.map((e) => e.ts);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
    expect(report.ruledOut.some((r) => r.title === "Ingress traffic surge")).toBe(true);
    expect(report.remediations.length).toBeGreaterThan(0);
    expect(report.remediations[0].service).toBe(truth.service);
    expect(report.summary).toContain(report.hypotheses[0].title);
  });
});

describe("scenario-specific reasoning", () => {
  it("db-latency-spike: dismisses the decoy auth-service config change with contradicting evidence", async () => {
    const { report } = await run("db-latency-spike", 5);
    const healthy = report.findings.find((f) => f.kind === "post_deploy_healthy" && f.service === "auth-service");
    expect(healthy).toBeDefined();
    expect(report.hypotheses.some((h) => h.category === "deployment_regression" && h.service === "auth-service")).toBe(false);
    expect(report.ruledOut.some((r) => r.title.includes("auth-service"))).toBe(true);
    expect(report.findings.some((f) => f.kind === "saturation" && f.service === "postgres-primary")).toBe(true);
    expect(report.findings.some((f) => f.kind === "latency_hotspot" && f.service === "postgres-primary")).toBe(true);
  });

  it("bad-deploy: links the error signature to the new version and ranks the decoy deploy lower", async () => {
    const { report } = await run("bad-deploy", 9);
    const corr = report.findings.find((f) => f.kind === "version_correlated_errors");
    expect(corr?.service).toBe("payment-service");
    expect(corr?.data?.version).toBe("v2.14.0");
    expect(report.findings.filter((f) => f.kind === "version_correlated_errors").every((f) => f.service === "payment-service")).toBe(true);
    const decoy = report.hypotheses.find((h) => h.service === "order-service" && h.category === "deployment_regression");
    if (decoy) {
      expect(decoy.rank).toBeGreaterThan(1);
      expect(decoy.contradictoryEvidence.length).toBeGreaterThan(0);
    }
    expect(report.remediations[0].kind).toBe("rollback");
    expect(report.remediations[0].commandPreview).toContain("v2.13.4");
  });

  it("cache-failure: treats the postgres anomaly as load-induced", async () => {
    const { report } = await run("cache-failure", 3);
    const db = report.hypotheses.find((h) => h.service === "postgres-primary");
    expect(db).toBeDefined();
    expect(db!.rank).toBeGreaterThan(1);
    expect(db!.contradictoryEvidence.some((e) => /overloaded by callers|earlier/.test(e.reason))).toBe(true);
    const top = report.hypotheses[0];
    expect(top.title).toContain("shifting load onto postgres-primary");
  });

  it("is deterministic for the same seed", async () => {
    const a = await run("cache-failure", 1234);
    const b = await run("cache-failure", 1234);
    expect(a.report.hypotheses.map((h) => [h.title, h.confidence])).toEqual(b.report.hypotheses.map((h) => [h.title, h.confidence]));
    expect(a.report.findings.map((f) => f.title)).toEqual(b.report.findings.map((f) => f.title));
  });
});
