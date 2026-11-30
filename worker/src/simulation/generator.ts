import type { Deployment, LogEntry, LogLevel, MetricSeries, Span } from "../../../shared/types";
import { METRIC_UNITS, SERVICES } from "../catalog";
import { createRng, type Rng } from "../lib/rng";

export const POINTS = 61; // one hour of 1-minute samples
export const STEP_MS = 60_000;

/** Baseline (healthy) values per service and metric, with relative noise. */
const BASELINES: Record<string, Record<string, [mean: number, noise: number]>> = {
  "api-gateway": { request_rate: [420, 0.05], error_rate: [0.3, 0.3], latency_p95: [180, 0.06], cpu: [35, 0.06] },
  "auth-service": { request_rate: [380, 0.05], error_rate: [0.1, 0.35], latency_p95: [45, 0.07], cpu: [30, 0.06] },
  "order-service": { request_rate: [140, 0.06], error_rate: [0.2, 0.3], latency_p95: [120, 0.07], cpu: [40, 0.06] },
  "payment-service": { request_rate: [60, 0.07], error_rate: [0.2, 0.3], latency_p95: [210, 0.07], cpu: [28, 0.06] },
  "postgres-primary": { request_rate: [900, 0.05], error_rate: [0.02, 0.4], latency_p95: [9, 0.08], cpu: [33, 0.05], active_connections: [38, 0.06] },
  "redis-cache": { request_rate: [2400, 0.04], error_rate: [0, 0], latency_p95: [1.2, 0.08], hit_ratio: [94, 0.01], memory_used: [62, 0.01] },
};

export type MetricEffect = (i: number, base: number, rng: Rng) => number;

/** Linear ramp from base to `target` starting at index `from` over `ramp` points, then hold with noise. */
export function shift(from: number, target: number, ramp = 2, noise = 0.06): MetricEffect {
  return (i, base, rng) => {
    if (i < from) return base;
    const t = Math.min(1, (i - from + 1) / Math.max(1, ramp));
    const v = base + (target - base) * t;
    return v * (1 + rng.gauss(0, noise));
  };
}

export interface BuildContext {
  rng: Rng;
  runId: string;
  startTs: number;
  anchorTs: number;
  onsetIdx: number;
  onsetTs: number;
  tsAt: (i: number) => number;
  versions: Record<string, string>;
  effects: Record<string, Record<string, MetricEffect>>;
  logs: LogEntry[];
  spans: Span[];
  deployments: Deployment[];
  log: (ts: number, service: string, level: LogLevel, message: string, attrs?: Record<string, unknown>, traceId?: string | null) => void;
  /** Emit a templated log line roughly `perMin` times per minute between indices [from, to). */
  emit: (service: string, level: LogLevel, from: number, to: number, perMin: number, make: (rng: Rng) => { message: string; attrs?: Record<string, unknown> }) => void;
  deploy: (d: Omit<Deployment, "id" | "runId" | "commitSha"> & { commitSha?: string }) => Deployment;
}

export interface GeneratedTelemetry {
  logs: LogEntry[];
  series: MetricSeries[];
  spans: Span[];
  deployments: Deployment[];
  startTs: number;
  onsetTs: number;
}

export function createBuildContext(runId: string, seed: number, anchorTs: number): BuildContext {
  const rng = createRng(seed);
  const startTs = Math.floor((anchorTs - (POINTS - 1) * STEP_MS) / STEP_MS) * STEP_MS;
  const onsetIdx = 44 + rng.int(0, 2);
  const logs: LogEntry[] = [];
  const versions: Record<string, string> = Object.fromEntries(SERVICES.map((s) => [s.id, s.version]));
  let logSeq = 0;
  const ctx: BuildContext = {
    rng,
    runId,
    startTs,
    anchorTs,
    onsetIdx,
    onsetTs: startTs + onsetIdx * STEP_MS,
    tsAt: (i) => startTs + i * STEP_MS,
    versions,
    effects: {},
    logs,
    spans: [],
    deployments: [],
    log: (ts, service, level, message, attrs = {}, traceId = null) => {
      logs.push({
        id: `${runId}-l${(logSeq++).toString().padStart(4, "0")}`,
        runId,
        ts: Math.round(ts),
        service,
        level,
        message,
        traceId,
        attrs: { version: versionAt(ctx, service, ts), host: hostFor(service, rng), ...attrs },
      });
    },
    emit: (service, level, from, to, perMin, make) => {
      for (let i = from; i < Math.min(to, POINTS - 1); i++) {
        let count = Math.floor(perMin);
        if (rng.chance(perMin - count)) count++;
        for (let k = 0; k < count; k++) {
          const { message, attrs } = make(rng);
          ctx.log(ctx.tsAt(i) + rng.int(0, STEP_MS - 1), service, level, message, attrs);
        }
      }
    },
    deploy: (d) => {
      const dep: Deployment = {
        ...d,
        id: `${runId}-d${ctx.deployments.length}`,
        runId,
        commitSha: d.commitSha ?? rng.hex(12),
        ts: Math.round(d.ts),
      };
      ctx.deployments.push(dep);
      return dep;
    },
  };
  return ctx;
}

const HOST_SUFFIX: Record<string, string[]> = {};
function hostFor(service: string, rng: Rng): string {
  if (!HOST_SUFFIX[service]) HOST_SUFFIX[service] = ["7d9f4", "b81c2", "c03aa"];
  if (service === "postgres-primary") return "pg-primary-0";
  if (service === "redis-cache") return "redis-0";
  return `${service}-${rng.pick(HOST_SUFFIX[service])}`;
}

function versionAt(ctx: BuildContext, service: string, ts: number): string {
  // The latest successful deployment at or before `ts` determines the running version.
  const deps = ctx.deployments.filter((d) => d.service === service && d.ts <= ts && d.changeType !== "config").sort((a, b) => a.ts - b.ts);
  if (deps.length) return deps[deps.length - 1].version;
  const first = ctx.deployments.filter((d) => d.service === service && d.changeType !== "config").sort((a, b) => a.ts - b.ts)[0];
  return first ? first.previousVersion : ctx.versions[service];
}

export function buildSeries(ctx: BuildContext): MetricSeries[] {
  const out: MetricSeries[] = [];
  for (const [service, metrics] of Object.entries(BASELINES)) {
    for (const [metric, [mean, noise]] of Object.entries(metrics)) {
      const effect = ctx.effects[service]?.[metric];
      const points: number[] = [];
      for (let i = 0; i < POINTS; i++) {
        const base = mean * (1 + ctx.rng.gauss(0, noise));
        let v = effect ? effect(i, base, ctx.rng) : base;
        if (metric === "error_rate" || metric === "hit_ratio" || metric === "cpu" || metric === "memory_used") v = Math.min(100, v);
        if (metric === "active_connections") v = Math.min(100, Math.round(v));
        points.push(Math.max(0, Math.round(v * 100) / 100));
      }
      out.push({ id: `${ctx.runId}-m-${service}-${metric}`, runId: ctx.runId, service, metric, unit: METRIC_UNITS[metric] ?? "", startTs: ctx.startTs, stepMs: STEP_MS, points });
    }
  }
  return out;
}

/** Healthy background logs shared by every scenario so that signature novelty is meaningful. */
export function baselineLogs(ctx: BuildContext) {
  const amt = (r: Rng) => (r.int(900, 25000) / 100).toFixed(2);
  ctx.emit("api-gateway", "info", 0, POINTS, 0.45, (r) => ({ message: `${r.pick(["GET /v1/orders", "POST /v1/checkout", "GET /v1/session"])} 200 in ${r.int(40, 190)}ms`, attrs: { status: 200 } }));
  ctx.emit("api-gateway", "warn", 0, POINTS, 0.05, (r) => ({ message: `GET /v1/orders 499 client closed request after ${r.int(800, 1500)}ms`, attrs: { status: 499 } }));
  ctx.emit("auth-service", "info", 0, POINTS, 0.3, (r) => ({ message: `session validated user_id=u_${r.hex(6)} cache=hit`, attrs: { peer: "redis-cache" } }));
  ctx.emit("order-service", "info", 0, POINTS, 0.3, (r) => ({ message: `order ord_${r.hex(8)} created items=${r.int(1, 6)} total=${amt(r)}` }));
  ctx.emit("order-service", "warn", 0, POINTS, 0.04, () => ({ message: "retrying inventory lookup (attempt 2/3)" }));
  ctx.emit("payment-service", "info", 0, POINTS, 0.22, (r) => ({ message: `charge ch_${r.hex(10)} succeeded amount=${amt(r)} currency=USD` }));
  ctx.emit("postgres-primary", "info", 0, POINTS, 0.08, (r) => ({ message: `checkpoint complete: wrote ${r.int(400, 3000)} buffers (${(r.int(10, 90) / 10).toFixed(1)}%)` }));
  ctx.emit("redis-cache", "info", 0, POINTS, 0.04, () => ({ message: "Background saving terminated with success" }));
}

// ---------------------------------------------------------------------------
// Distributed traces
// ---------------------------------------------------------------------------

export interface FaultProfile {
  dbExtraMs?: (rng: Rng) => number;
  dbTimeoutChance?: number;
  paymentError?: boolean;
  redisDown?: boolean;
  dbLoadExtraMs?: (rng: Rng) => number;
}

interface SpanSpec {
  service: string;
  operation: string;
  selfMs: number;
  status?: "ok" | "error";
  attrs?: Record<string, unknown>;
  children?: SpanSpec[];
  /** if true, an error in a child does not propagate (handled fallback). */
  handlesChildErrors?: boolean;
}

function materialize(ctx: BuildContext, spec: SpanSpec, traceId: string, parentId: string | null, startTs: number): { span: Span; endTs: number; error: boolean } {
  const spanId = `${traceId.slice(0, 8)}${ctx.rng.hex(8)}`;
  let cursor = startTs + spec.selfMs * 0.3;
  let childError = false;
  const childSpans: Span[] = [];
  for (const child of spec.children ?? []) {
    const r = materialize(ctx, child, traceId, spanId, cursor);
    cursor = r.endTs;
    // Cache errors are handled by callers via fallback-to-database, so they do not propagate.
    if (r.error && child.service !== "redis-cache") childError = true;
    childSpans.push(r.span);
  }
  const endTs = cursor + spec.selfMs * 0.7;
  const error = spec.status === "error" || (childError && !spec.handlesChildErrors);
  const attrs: Record<string, unknown> = { ...(spec.attrs ?? {}), version: versionAt(ctx, spec.service, startTs) };
  if (error && spec.status !== "error" && childError) attrs["error.propagated"] = true;
  const span: Span = {
    spanId,
    traceId,
    parentId,
    runId: ctx.runId,
    service: spec.service,
    operation: spec.operation,
    startTs: Math.round(startTs),
    durationMs: Math.round((endTs - startTs) * 10) / 10,
    status: error ? "error" : "ok",
    attrs,
  };
  ctx.spans.push(span);
  return { span, endTs, error };
}

export function buildTraces(ctx: BuildContext, fault: FaultProfile, count = 18) {
  const { rng } = ctx;
  for (let t = 0; t < count; t++) {
    // Spread traces over the hour, with extra sampling after onset (tail-based sampling keeps errors).
    const i = t < count / 2 ? rng.int(2, ctx.onsetIdx - 3) : rng.int(ctx.onsetIdx + 1, POINTS - 2);
    const ts = ctx.tsAt(i) + rng.int(0, STEP_MS - 1);
    const incident = ts >= ctx.onsetTs + STEP_MS;
    const f: FaultProfile = incident ? fault : {};
    const traceId = rng.hex(16);
    const dbOp = (operation: string, statement: string, baseMs: number): SpanSpec => {
      let selfMs = baseMs * rng.range(0.7, 1.4);
      let status: "ok" | "error" = "ok";
      const attrs: Record<string, unknown> = { "db.system": "postgresql", "db.statement": statement };
      if (f.dbExtraMs) selfMs += f.dbExtraMs(rng);
      if (f.dbLoadExtraMs) selfMs += f.dbLoadExtraMs(rng);
      if (f.dbTimeoutChance && rng.chance(f.dbTimeoutChance)) {
        selfMs = 5000;
        status = "error";
        attrs["error.message"] = "canceling statement due to statement timeout";
      }
      return { service: "postgres-primary", operation, selfMs, status, attrs };
    };
    const redisGet = (key: string): SpanSpec =>
      f.redisDown
        ? { service: "redis-cache", operation: "GET", selfMs: rng.range(1, 3), status: "error", attrs: { "db.system": "redis", "db.key": key, "error.message": "connect ECONNREFUSED 10.0.3.12:6379" } }
        : { service: "redis-cache", operation: "GET", selfMs: rng.range(0.4, 1.5), attrs: { "db.system": "redis", "db.key": key, "cache.hit": true } };

    const authChildren: SpanSpec[] = [redisGet("session:*")];
    if (f.redisDown) authChildren.push(dbOp("SELECT sessions", "SELECT * FROM sessions WHERE token = $1", 6));
    const auth: SpanSpec = { service: "auth-service", operation: "ValidateSession", selfMs: rng.range(6, 14), children: authChildren, handlesChildErrors: true };

    const checkout = rng.chance(0.6);
    let root: SpanSpec;
    if (checkout) {
      const paymentChildren: SpanSpec[] = f.paymentError ? [] : [dbOp("INSERT charges", "INSERT INTO charges (order_id, amount, currency) VALUES ($1,$2,$3)", 5)];
      const payment: SpanSpec = f.paymentError
        ? { service: "payment-service", operation: "POST /v1/charges", selfMs: rng.range(8, 20), status: "error", attrs: { "http.status_code": 500, "error.message": "TypeError: Cannot read properties of undefined (reading 'currency')" } }
        : { service: "payment-service", operation: "POST /v1/charges", selfMs: rng.range(60, 110), children: paymentChildren, attrs: { "http.status_code": 200, provider: "stripe-sandbox" } };
      const orderChildren: SpanSpec[] = [redisGet("catalog:*")];
      if (f.redisDown) orderChildren.push(dbOp("SELECT products", "SELECT * FROM products WHERE id = ANY($1)", 8));
      orderChildren.push(dbOp("INSERT orders", "INSERT INTO orders (customer_id, total) VALUES ($1,$2)", 4), payment);
      const order: SpanSpec = { service: "order-service", operation: "POST /orders/checkout", selfMs: rng.range(15, 35), children: orderChildren };
      root = { service: "api-gateway", operation: "POST /v1/checkout", selfMs: rng.range(4, 9), children: [auth, order], attrs: { "http.route": "/v1/checkout" } };
    } else {
      const order: SpanSpec = {
        service: "order-service",
        operation: "GET /orders",
        selfMs: rng.range(10, 25),
        children: [dbOp("SELECT orders", "SELECT o.* FROM orders o WHERE o.customer_email = $1 ORDER BY created_at DESC LIMIT 50", 7)],
      };
      root = { service: "api-gateway", operation: "GET /v1/orders", selfMs: rng.range(3, 7), children: [auth, order], attrs: { "http.route": "/v1/orders" } };
    }
    const r = materialize(ctx, root, traceId, null, ts);
    if (r.error) r.span.attrs["http.status_code"] = r.span.durationMs >= 4900 ? 504 : 502;
    else r.span.attrs["http.status_code"] = 200;
  }
}

export function finish(ctx: BuildContext): GeneratedTelemetry {
  const series = buildSeries(ctx);
  // Correlate a few logs to traces: attach trace ids to error logs of services that have erroring spans.
  const errorSpans = ctx.spans.filter((s) => s.status === "error");
  for (const log of ctx.logs) {
    if (log.level !== "error" || log.traceId) continue;
    const match = errorSpans.find((s) => s.service === log.service && Math.abs(s.startTs - log.ts) < 5 * STEP_MS);
    if (match) log.traceId = match.traceId;
  }
  ctx.logs.sort((a, b) => a.ts - b.ts);
  return { logs: ctx.logs, series, spans: ctx.spans, deployments: ctx.deployments, startTs: ctx.startTs, onsetTs: ctx.onsetTs };
}
