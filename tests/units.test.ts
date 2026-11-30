import { describe, expect, it } from "vitest";
import { buildIncidentFromSignals, evaluateMonitors } from "../worker/src/detection/detector";
import { proximityStrength } from "../worker/src/investigation/deployments";
import { logSignature, mean, stddev } from "../worker/src/investigation/stats";
import { assertTransition } from "../worker/src/core/incidents";
import { generateRun } from "../worker/src/simulation/scenarios";
import { createRng } from "../worker/src/lib/rng";

describe("log signatures", () => {
  it("normalises ids, numbers, IPs and hex so repeated errors group together", () => {
    const a = logSignature("redis GET session:bc49d836 failed: connect ECONNREFUSED 10.0.3.12:6379 — falling back");
    const b = logSignature("redis GET session:0f1e2d3c failed: connect ECONNREFUSED 10.0.3.13:6379 — falling back");
    expect(a).toBe(b);
    expect(a).toContain("<ip>");
    expect(logSignature("order ord_51df0adf created items=3")).toBe(logSignature("order ord_99aa00bb created items=5"));
  });
  it("only uses the first line of multi-line stack traces", () => {
    expect(logSignature("TypeError: x\n    at foo (a.ts:1:2)")).toBe("TypeError: x");
  });
});

describe("stats", () => {
  it("computes mean and sample standard deviation", () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(stddev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(mean([])).toBe(0);
  });
  it("scores deployment proximity monotonically", () => {
    const m = 60_000;
    expect(proximityStrength(2 * m)).toBe(1);
    expect(proximityStrength(20 * m)).toBeLessThan(1);
    expect(proximityStrength(45 * m)).toBeLessThan(proximityStrength(20 * m));
    expect(proximityStrength(90 * m)).toBeLessThan(proximityStrength(45 * m));
    expect(proximityStrength(-5 * m)).toBeLessThan(0.1);
  });
  it("seeded RNG is reproducible", () => {
    const a = createRng(5);
    const b = createRng(5);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
  });
});

describe("monitors / incident detection", () => {
  const anchor = Date.UTC(2026, 10, 30, 12);
  it.each([
    ["db-latency-spike", ["postgres-primary", "api-gateway"], "connection_saturation"],
    ["bad-deploy", ["payment-service", "api-gateway"], "high_error_rate"],
    ["cache-failure", ["redis-cache", "api-gateway"], "cache_hit_drop"],
  ] as const)("%s fires alerts and opens one incident", (scenario, services, rule) => {
    const run = generateRun(scenario, "r1", 99, anchor);
    const signals = evaluateMonitors(run.series);
    expect(signals.some((s) => s.rule === rule)).toBe(true);
    const inc = buildIncidentFromSignals(signals)!;
    expect(inc).not.toBeNull();
    for (const s of services) expect(inc.affectedServices).toContain(s);
    expect(inc.detectedAt).toBeGreaterThan(run.onsetTs - 60_000);
    expect(inc.detectedAt).toBeLessThanOrEqual(anchor);
    expect(inc.title).toMatch(/api-gateway/); // primary symptom is user-facing, not the cause
    expect(["critical", "high", "medium"]).toContain(inc.severity);
  });
  it("does not fire on healthy baseline data", () => {
    const run = generateRun("bad-deploy", "r2", 1, anchor);
    const healthy = run.series.map((s) => ({ ...s, points: s.points.slice(0, 30) }));
    expect(evaluateMonitors(healthy)).toEqual([]);
  });
  it("generates interconnected telemetry (logs reference traces, spans carry versions)", () => {
    const run = generateRun("bad-deploy", "r3", 3, anchor);
    expect(run.logs.length).toBeGreaterThan(100);
    expect(run.spans.length).toBeGreaterThan(50);
    expect(run.logs.some((l) => l.traceId && run.spans.some((s) => s.traceId === l.traceId))).toBe(true);
    const after = run.spans.filter((s) => s.service === "payment-service" && s.startTs > run.deployments[1].ts);
    expect(after.every((s) => s.attrs.version === "v2.14.0")).toBe(true);
  });
});

describe("incident status transitions", () => {
  it("allows forward progress and reopening, rejects invalid moves", () => {
    expect(() => assertTransition("open", "investigating")).not.toThrow();
    expect(() => assertTransition("identified", "resolved")).not.toThrow();
    expect(() => assertTransition("resolved", "open")).not.toThrow();
    expect(() => assertTransition("resolved", "mitigated")).toThrow(/Invalid status transition/);
    expect(() => assertTransition("mitigated", "open")).toThrow();
  });
});
