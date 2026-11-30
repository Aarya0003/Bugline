import type { HypothesisCategory, ScenarioInfo, ScenarioKey } from "../../../shared/types";
import { POINTS, STEP_MS, baselineLogs, buildTraces, createBuildContext, finish, shift, type BuildContext, type GeneratedTelemetry } from "./generator";

export interface GroundTruth {
  scenario: ScenarioKey;
  category: HypothesisCategory;
  service: string;
  description: string;
  expectedFindings: string[];
}

interface ScenarioDefinition extends ScenarioInfo {
  groundTruth: Omit<GroundTruth, "scenario">;
  build: (ctx: BuildContext) => void;
}

const MIN = STEP_MS;

/** Scenario 1 — slow query saturates the PostgreSQL connection pool; order/payment time out; gateway returns 504s. */
const dbLatency: ScenarioDefinition = {
  key: "db-latency-spike",
  name: "Database latency spike",
  summary: "A slow sequential-scan query on the orders table saturates postgres-primary's connection pool. Downstream services time out and the gateway starts returning 504s.",
  expectedRootCause: "postgres-primary: slow query (missing index on orders.customer_email) saturating the connection pool",
  groundTruth: {
    category: "database_saturation",
    service: "postgres-primary",
    description: "Slow query on orders.customer_email (sequential scan) saturated the postgres-primary connection pool.",
    expectedFindings: ["postgres-primary latency_p95 anomaly", "active_connections saturation", "slow query logs", "trace latency hotspot in postgres spans", "decoy auth-service config deploy is not correlated"],
  },
  build: (ctx) => {
    const k = ctx.onsetIdx;
    // Decoy: unrelated auth-service config change ~23 minutes before onset.
    ctx.deploy({ service: "auth-service", version: "v3.8.0", previousVersion: "v3.8.0", ts: ctx.onsetTs - 23 * MIN, author: "j.okafor", commitMessage: "config: raise session TTL from 30m to 45m", changeType: "config", status: "succeeded" });
    ctx.effects = {
      "postgres-primary": { latency_p95: shift(k, 1150, 2, 0.15), active_connections: shift(k + 1, 100, 2, 0.01), cpu: shift(k, 81, 2), request_rate: shift(k + 1, 610, 2) },
      "order-service": { latency_p95: shift(k + 1, 4800, 2, 0.04), error_rate: shift(k + 1, 24, 2, 0.12) },
      "payment-service": { latency_p95: shift(k + 2, 3900, 2, 0.05), error_rate: shift(k + 2, 17, 2, 0.12) },
      "api-gateway": { latency_p95: shift(k + 1, 5100, 2, 0.03), error_rate: shift(k + 1, 11 * ctx.rng.range(0.6, 1.35), 2, 0.1) },
    };
    baselineLogs(ctx);
    ctx.emit("postgres-primary", "warn", k, POINTS, 2.2, (r) => ({ message: `duration: ${r.int(1800, 4900)} ms  statement: SELECT o.* FROM orders o WHERE o.customer_email = $1 ORDER BY created_at DESC LIMIT 50`, attrs: { "db.plan": "Seq Scan on orders (rows=4.1M)" } }));
    ctx.emit("postgres-primary", "error", k + 1, POINTS, 1.2, () => ({ message: "FATAL: remaining connection slots are reserved for non-replication superuser connections" }));
    ctx.emit("order-service", "error", k + 1, POINTS, 2.5, () => ({ message: "Error: timeout acquiring connection from pool after 5000ms (pool=orders-db, max=50)", attrs: { peer: "postgres-primary" } }));
    ctx.emit("payment-service", "error", k + 2, POINTS, 1.4, () => ({ message: "could not obtain DB connection: pool exhausted (max=30) — postgres-primary:5432", attrs: { peer: "postgres-primary" } }));
    ctx.emit("api-gateway", "error", k + 1, POINTS, 2, (r) => ({ message: `upstream request timeout route=${r.pick(["/v1/orders", "/v1/checkout"])} status=504 upstream=order-service`, attrs: { status: 504, peer: "order-service" } }));
    buildTraces(ctx, { dbExtraMs: (r) => r.range(1800, 4600), dbTimeoutChance: 0.45 });
  },
};

/** Scenario 2 — payment-service v2.14.0 ships a null-dereference in charge normalisation. */
const badDeploy: ScenarioDefinition = {
  key: "bad-deploy",
  name: "Faulty deployment",
  summary: "payment-service v2.14.0 is deployed and starts throwing a TypeError on every charge. Checkout fails through order-service and the gateway returns 502s.",
  expectedRootCause: "payment-service deployment v2.14.0 introduced a TypeError in charge normalisation",
  groundTruth: {
    category: "deployment_regression",
    service: "payment-service",
    description: "Deployment payment-service v2.14.0 (refactor of charge payload normalisation) introduced a TypeError on every charge.",
    expectedFindings: ["deploy 2 minutes before onset", "new TypeError signature only on v2.14.0", "trace error origin in payment-service", "decoy order-service deploy is older and downstream-explained"],
  },
  build: (ctx) => {
    const k = ctx.onsetIdx;
    // Decoy: order-service deploy 37 minutes earlier with no regression.
    ctx.deploy({ service: "order-service", version: "v5.2.0", previousVersion: "v5.1.9", ts: ctx.onsetTs - 37 * MIN, author: "m.lindqvist", commitMessage: "feat(cart): show estimated delivery date", changeType: "deploy", status: "succeeded" });
    ctx.deploy({ service: "payment-service", version: "v2.14.0", previousVersion: "v2.13.4", ts: ctx.onsetTs - 2 * MIN - ctx.rng.int(0, 40_000), author: "a.reyes", commitMessage: "refactor(charges): normalize charge payload before provider call (#4821)", changeType: "deploy", status: "succeeded" });
    ctx.effects = {
      "payment-service": { error_rate: shift(k, 41, 1, 0.08), latency_p95: shift(k, 150, 1) },
      "order-service": { error_rate: shift(k, 14, 2, 0.1) },
      "api-gateway": { error_rate: shift(k, 6.5 * ctx.rng.range(0.55, 1.6), 2, 0.1) },
    };
    baselineLogs(ctx);
    ctx.emit("payment-service", "error", k, POINTS, 3, (r) => ({
      message: "TypeError: Cannot read properties of undefined (reading 'currency')\n    at normalizeChargePayload (src/charges/normalize.ts:88:31)\n    at ChargeController.create (src/charges/controller.ts:42:18)",
      attrs: { route: "POST /v1/charges", status: 500, order_id: `ord_${r.hex(8)}` },
    }));
    ctx.emit("order-service", "error", k, POINTS, 1.6, (r) => ({ message: `payment-service responded 500 for order ord_${r.hex(8)}: internal_error`, attrs: { peer: "payment-service" } }));
    ctx.emit("api-gateway", "error", k, POINTS, 1.2, () => ({ message: "upstream returned 502 route=/v1/checkout upstream=order-service", attrs: { status: 502, peer: "order-service" } }));
    buildTraces(ctx, { paymentError: true });
  },
};

/** Scenario 3 — Redis hits maxmemory, is OOM-killed and restarts empty; cache misses shift load to PostgreSQL. */
const cacheFailure: ScenarioDefinition = {
  key: "cache-failure",
  name: "Cache failure → database overload",
  summary: "redis-cache reaches maxmemory, is OOM-killed and restarts cold. Sessions and catalog reads fall back to postgres-primary, tripling its query load and raising latency everywhere.",
  expectedRootCause: "redis-cache failure (maxmemory/OOM restart) shifting load onto postgres-primary",
  groundTruth: {
    category: "cache_failure",
    service: "redis-cache",
    description: "redis-cache exhausted maxmemory and restarted; the cache-miss storm tripled query load on postgres-primary.",
    expectedFindings: ["redis memory_used precursor", "hit_ratio collapse", "ECONNREFUSED logs referencing redis", "postgres anomaly is load-induced (request_rate 3x)"],
  },
  build: (ctx) => {
    const k = ctx.onsetIdx;
    // Decoy: an older payment-service deploy, ~70 minutes before onset.
    ctx.deploy({ service: "payment-service", version: "v2.13.4", previousVersion: "v2.13.3", ts: ctx.onsetTs - 70 * MIN, author: "a.reyes", commitMessage: "fix: retry provider webhooks with jitter", changeType: "deploy", status: "succeeded" });
    ctx.effects = {
      "redis-cache": {
        memory_used: (i, base, rng) => (i < k - 6 ? base : i < k ? Math.min(99.5, base + (i - (k - 7)) * 6.2 + rng.gauss(0, 0.4)) : i < k + 3 ? 4 + (i - k) * 3 : 12 + (i - k) * 1.5),
        hit_ratio: shift(k, 4, 1, 0.2),
        error_rate: (i, _b, rng) => (i < k ? 0 : i < k + 4 ? 38 + rng.gauss(0, 4) : 6 + rng.gauss(0, 1.5)),
        latency_p95: shift(k, 38, 1, 0.15),
        request_rate: shift(k, 780, 1),
      },
      "postgres-primary": { request_rate: shift(k + 1, 2750, 2), cpu: shift(k + 1, 91, 2, 0.03), latency_p95: shift(k + 2, 140, 2, 0.12), active_connections: shift(k + 1, 84, 2, 0.04) },
      "auth-service": { latency_p95: shift(k + 1, 310, 2), error_rate: shift(k + 1, 2.4, 2, 0.15) },
      "order-service": { latency_p95: shift(k + 2, 640, 2), error_rate: shift(k + 2, 3.1, 2, 0.15) },
      "payment-service": { latency_p95: shift(k + 3, 300, 2) },
      "api-gateway": { latency_p95: shift(k + 2, 900 * ctx.rng.range(0.7, 2.4), 2), error_rate: shift(k + 2, 2.8 * ctx.rng.range(0.5, 1.4), 2, 0.15) },
    };
    baselineLogs(ctx);
    ctx.emit("redis-cache", "warn", k - 4, k, 1.5, (r) => ({ message: `used_memory=${(3.7 + r.next() * 0.29).toFixed(2)}G approaching maxmemory=4.00G; evicted_keys=0 (policy=noeviction)` }));
    ctx.log(ctx.tsAt(k) - 20_000, "redis-cache", "error", "OOM command not allowed when used memory > 'maxmemory'");
    ctx.log(ctx.tsAt(k) + 5_000, "redis-cache", "error", "redis-server killed by OOM killer (signal 9); supervisor restarting");
    ctx.log(ctx.tsAt(k) + 48_000, "redis-cache", "warn", "Server initialized; Ready to accept connections (dataset empty, RDB load skipped)");
    ctx.emit("auth-service", "warn", k, POINTS, 3, (r) => ({ message: `redis GET session:${r.hex(8)} failed: connect ECONNREFUSED 10.0.3.12:6379 — falling back to postgres`, attrs: { peer: "redis-cache" } }));
    ctx.emit("order-service", "warn", k + 1, POINTS, 1.5, (r) => ({ message: `cache miss for catalog:${r.int(100, 999)} — loading from postgres-primary`, attrs: { peer: "redis-cache" } }));
    ctx.emit("postgres-primary", "warn", k + 2, POINTS, 1.2, (r) => ({ message: `duration: ${r.int(180, 420)} ms  statement: SELECT * FROM sessions WHERE token = $1` }));
    ctx.emit("api-gateway", "error", k + 2, POINTS, 0.6, () => ({ message: "upstream request timeout route=/v1/session status=504 upstream=auth-service", attrs: { status: 504, peer: "auth-service" } }));
    buildTraces(ctx, { redisDown: true, dbLoadExtraMs: (r) => r.range(60, 160) });
  },
};

export const SCENARIOS: Record<ScenarioKey, ScenarioDefinition> = {
  "db-latency-spike": dbLatency,
  "bad-deploy": badDeploy,
  "cache-failure": cacheFailure,
};

export const SCENARIO_KEYS = Object.keys(SCENARIOS) as ScenarioKey[];

export function listScenarios(): ScenarioInfo[] {
  return SCENARIO_KEYS.map((k) => {
    const s = SCENARIOS[k];
    return { key: s.key, name: s.name, summary: s.summary, expectedRootCause: s.expectedRootCause };
  });
}

export function generateRun(scenario: ScenarioKey, runId: string, seed: number, anchorTs: number): GeneratedTelemetry & { groundTruth: GroundTruth } {
  const def = SCENARIOS[scenario];
  const ctx = createBuildContext(runId, seed, anchorTs);
  def.build(ctx);
  return { ...finish(ctx), groundTruth: { scenario, ...def.groundTruth } };
}
