import type {
  Deployment,
  Incident,
  IncidentEvent,
  IncidentStatus,
  InvestigationReport,
  InvestigationSummary,
  LogEntry,
  MetricSeries,
  RemediationAction,
  Service,
  ServiceDependency,
  Severity,
  Span,
  TraceSummary,
} from "../../../shared/types";
import { safeJson } from "../lib/http";
import type { GroundTruth } from "../simulation/scenarios";

// D1 allows at most 100 bound parameters per statement.
const MAX_PARAMS = 100;

/** Builds chunked multi-row INSERT statements. */
export function bulkInsert(db: D1Database, table: string, columns: string[], rows: unknown[][], verb = "INSERT"): D1PreparedStatement[] {
  const perStmt = Math.max(1, Math.floor(MAX_PARAMS / columns.length));
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += perStmt) {
    const chunk = rows.slice(i, i + perStmt);
    const placeholders = chunk.map(() => `(${columns.map(() => "?").join(",")})`).join(",");
    out.push(db.prepare(`${verb} INTO ${table} (${columns.join(",")}) VALUES ${placeholders}`).bind(...chunk.flat()));
  }
  return out;
}

export async function runBatches(db: D1Database, stmts: D1PreparedStatement[], size = 40) {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

export function mapIncident(r: Row): Incident {
  return {
    id: r.id as string,
    number: r.number as number,
    title: r.title as string,
    description: r.description as string,
    severity: r.severity as Severity,
    status: r.status as IncidentStatus,
    affectedServices: safeJson<string[]>(r.affected_services_json as string, []),
    startedAt: r.started_at as number,
    detectedAt: r.detected_at as number,
    resolvedAt: (r.resolved_at as number | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    scenario: (r.scenario as Incident["scenario"]) ?? null,
    isSimulated: Boolean(r.is_simulated),
    detection: safeJson(r.detection_json as string, []),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}

const mapLog = (r: Row): LogEntry => ({ id: r.id as string, runId: r.run_id as string, ts: r.ts as number, service: r.service as string, level: r.level as LogEntry["level"], message: r.message as string, traceId: (r.trace_id as string | null) ?? null, attrs: safeJson(r.attrs_json as string, {}) });
const mapSeries = (r: Row): MetricSeries => ({ id: r.id as string, runId: r.run_id as string, service: r.service as string, metric: r.metric as string, unit: r.unit as string, startTs: r.start_ts as number, stepMs: r.step_ms as number, points: safeJson<number[]>(r.points_json as string, []) });
const mapSpan = (r: Row): Span => ({ spanId: r.span_id as string, traceId: r.trace_id as string, parentId: (r.parent_id as string | null) ?? null, runId: r.run_id as string, service: r.service as string, operation: r.operation as string, startTs: r.start_ts as number, durationMs: r.duration_ms as number, status: r.status as Span["status"], attrs: safeJson(r.attrs_json as string, {}) });
const mapDeployment = (r: Row): Deployment => ({ id: r.id as string, runId: r.run_id as string, service: r.service as string, version: r.version as string, previousVersion: r.previous_version as string, ts: r.ts as number, author: r.author as string, commitSha: r.commit_sha as string, commitMessage: r.commit_message as string, changeType: r.change_type as Deployment["changeType"], status: r.status as Deployment["status"] });
const mapEvent = (r: Row): IncidentEvent => ({ id: r.id as number, incidentId: r.incident_id as string, ts: r.ts as number, type: r.type as IncidentEvent["type"], message: r.message as string, actor: r.actor as string, data: safeJson(r.data_json as string, null) });
export const mapRemediation = (r: Row): RemediationAction => ({
  id: r.id as string,
  incidentId: r.incident_id as string,
  investigationId: (r.investigation_id as string | null) ?? null,
  hypothesisId: (r.hypothesis_id as string | null) ?? null,
  kind: r.kind as RemediationAction["kind"],
  title: r.title as string,
  description: r.description as string,
  service: r.service as string,
  risk: r.risk as RemediationAction["risk"],
  commandPreview: r.command_preview as string,
  status: r.status as RemediationAction["status"],
  approvedBy: (r.approved_by as string | null) ?? null,
  approvedAt: (r.approved_at as number | null) ?? null,
  executedAt: (r.executed_at as number | null) ?? null,
  result: (r.result as string | null) ?? null,
  createdAt: r.created_at as number,
});
const mapInvestigationSummary = (r: Row): InvestigationSummary => ({
  id: r.id as string,
  incidentId: r.incident_id as string,
  incidentTitle: (r.incident_title as string | undefined) ?? undefined,
  severity: (r.severity as Severity | undefined) ?? undefined,
  status: r.status as InvestigationSummary["status"],
  engine: r.engine as InvestigationSummary["engine"],
  model: (r.model as string | null) ?? null,
  startedAt: r.started_at as number,
  completedAt: (r.completed_at as number | null) ?? null,
  topHypothesis: (r.top_hypothesis as string | null) ?? null,
  topService: (r.top_service as string | null) ?? null,
  topConfidence: (r.top_confidence as number | null) ?? null,
  matchedGroundTruth: r.matched_ground_truth === null || r.matched_ground_truth === undefined ? null : Boolean(r.matched_ground_truth),
});

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export async function listServices(db: D1Database): Promise<Service[]> {
  const { results } = await db.prepare("SELECT * FROM services ORDER BY tier, id").all<Row>();
  return results.map((r) => ({ id: r.id as string, name: r.name as string, kind: r.kind as Service["kind"], team: r.team as string, tier: r.tier as number, description: r.description as string, runtime: r.runtime as string, version: r.version as string }));
}

export async function listDependencies(db: D1Database): Promise<ServiceDependency[]> {
  const { results } = await db.prepare("SELECT source, target, protocol FROM service_dependencies").all<Row>();
  return results.map((r) => ({ source: r.source as string, target: r.target as string, protocol: r.protocol as ServiceDependency["protocol"] }));
}

// ---------------------------------------------------------------------------
// Incidents
// ---------------------------------------------------------------------------

export interface IncidentFilter {
  q?: string;
  severity?: Severity;
  status?: IncidentStatus | "active";
  service?: string;
  limit: number;
  offset: number;
}

export async function listIncidents(db: D1Database, f: IncidentFilter) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.q) {
    where.push("(title LIKE ? OR description LIKE ? OR id LIKE ?)");
    const like = `%${f.q}%`;
    params.push(like, like, like);
  }
  if (f.severity) {
    where.push("severity = ?");
    params.push(f.severity);
  }
  if (f.status === "active") where.push("status <> 'resolved'");
  else if (f.status) {
    where.push("status = ?");
    params.push(f.status);
  }
  if (f.service) {
    where.push("affected_services_json LIKE ?");
    params.push(`%"${f.service}"%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [{ results }, count] = await Promise.all([
    db.prepare(`SELECT * FROM incidents ${clause} ORDER BY detected_at DESC LIMIT ? OFFSET ?`).bind(...params, f.limit, f.offset).all<Row>(),
    db.prepare(`SELECT COUNT(*) AS n FROM incidents ${clause}`).bind(...params).first<{ n: number }>(),
  ]);
  const items = results.map(mapIncident);
  await attachLastInvestigation(db, items);
  return { items, total: count?.n ?? 0, limit: f.limit, offset: f.offset };
}

export async function attachLastInvestigation(db: D1Database, incidents: Incident[]) {
  if (!incidents.length) return;
  const ids = incidents.map((i) => i.id);
  const { results } = await db
    .prepare(
      `SELECT i.* FROM investigations i JOIN (SELECT incident_id, MAX(started_at) AS m FROM investigations WHERE incident_id IN (${ids.map(() => "?").join(",")}) GROUP BY incident_id) x ON x.incident_id = i.incident_id AND x.m = i.started_at`,
    )
    .bind(...ids)
    .all<Row>();
  const byIncident = new Map(results.map((r) => [r.incident_id as string, mapInvestigationSummary(r)]));
  for (const inc of incidents) inc.lastInvestigation = byIncident.get(inc.id) ?? null;
}

export async function getIncident(db: D1Database, id: string): Promise<Incident | null> {
  const r = await db.prepare("SELECT * FROM incidents WHERE id = ?").bind(id).first<Row>();
  if (!r) return null;
  const inc = mapIncident(r);
  await attachLastInvestigation(db, [inc]);
  return inc;
}

export async function nextIncidentNumber(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT COALESCE(MAX(number), 1000) + 1 AS n FROM incidents").first<{ n: number }>();
  return r?.n ?? 1001;
}

export function insertIncidentStmt(db: D1Database, inc: Incident) {
  return db
    .prepare(
      `INSERT INTO incidents (id, number, title, description, severity, status, affected_services_json, started_at, detected_at, resolved_at, run_id, scenario, is_simulated, detection_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(inc.id, inc.number, inc.title, inc.description, inc.severity, inc.status, JSON.stringify(inc.affectedServices), inc.startedAt, inc.detectedAt, inc.resolvedAt, inc.runId, inc.scenario, inc.isSimulated ? 1 : 0, JSON.stringify(inc.detection), inc.createdAt, inc.updatedAt);
}

export function eventStmt(db: D1Database, e: Omit<IncidentEvent, "id">) {
  return db.prepare("INSERT INTO incident_events (incident_id, ts, type, message, actor, data_json) VALUES (?,?,?,?,?,?)").bind(e.incidentId, e.ts, e.type, e.message, e.actor, e.data ? JSON.stringify(e.data) : null);
}

export async function listEvents(db: D1Database, incidentId: string): Promise<IncidentEvent[]> {
  const { results } = await db.prepare("SELECT * FROM incident_events WHERE incident_id = ? ORDER BY ts ASC, id ASC").bind(incidentId).all<Row>();
  return results.map(mapEvent);
}

export async function updateIncidentStatus(db: D1Database, id: string, status: IncidentStatus, ts: number) {
  await db.prepare("UPDATE incidents SET status = ?, updated_at = ?, resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE NULL END WHERE id = ?").bind(status, ts, status, ts, id).run();
}

// ---------------------------------------------------------------------------
// Telemetry
// ---------------------------------------------------------------------------

export function telemetryInsertStmts(db: D1Database, t: { logs: LogEntry[]; series: MetricSeries[]; spans: Span[]; deployments: Deployment[] }) {
  return [
    ...bulkInsert(db, "logs", ["id", "run_id", "ts", "service", "level", "message", "trace_id", "attrs_json"], t.logs.map((l) => [l.id, l.runId, l.ts, l.service, l.level, l.message, l.traceId, JSON.stringify(l.attrs)])),
    ...bulkInsert(db, "metric_series", ["id", "run_id", "service", "metric", "unit", "start_ts", "step_ms", "points_json"], t.series.map((s) => [s.id, s.runId, s.service, s.metric, s.unit, s.startTs, s.stepMs, JSON.stringify(s.points)])),
    ...bulkInsert(db, "spans", ["span_id", "trace_id", "parent_id", "run_id", "service", "operation", "start_ts", "duration_ms", "status", "attrs_json"], t.spans.map((s) => [s.spanId, s.traceId, s.parentId, s.runId, s.service, s.operation, s.startTs, s.durationMs, s.status, JSON.stringify(s.attrs)])),
    ...bulkInsert(db, "deployments", ["id", "run_id", "service", "version", "previous_version", "ts", "author", "commit_sha", "commit_message", "change_type", "status"], t.deployments.map((d) => [d.id, d.runId, d.service, d.version, d.previousVersion, d.ts, d.author, d.commitSha, d.commitMessage, d.changeType, d.status])),
  ];
}

export interface TelemetryQuery {
  runId?: string;
  service?: string;
  from?: number;
  to?: number;
}

function telemetryWhere(q: TelemetryQuery, tsCol: string) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (q.runId) (where.push("run_id = ?"), params.push(q.runId));
  if (q.service) (where.push("service = ?"), params.push(q.service));
  if (q.from !== undefined) (where.push(`${tsCol} >= ?`), params.push(q.from));
  if (q.to !== undefined) (where.push(`${tsCol} <= ?`), params.push(q.to));
  return { where, params };
}

export async function queryLogs(db: D1Database, q: TelemetryQuery & { level?: string; search?: string; limit: number; offset?: number }) {
  const { where, params } = telemetryWhere(q, "ts");
  if (q.level) (where.push("level = ?"), params.push(q.level));
  if (q.search) (where.push("message LIKE ?"), params.push(`%${q.search}%`));
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [{ results }, count] = await Promise.all([
    db.prepare(`SELECT * FROM logs ${clause} ORDER BY ts DESC LIMIT ? OFFSET ?`).bind(...params, q.limit, q.offset ?? 0).all<Row>(),
    db.prepare(`SELECT COUNT(*) AS n FROM logs ${clause}`).bind(...params).first<{ n: number }>(),
  ]);
  return { items: results.map(mapLog), total: count?.n ?? 0 };
}

export async function allLogsForRun(db: D1Database, runId: string) {
  const { results } = await db.prepare("SELECT * FROM logs WHERE run_id = ? ORDER BY ts").bind(runId).all<Row>();
  return results.map(mapLog);
}

export async function querySeries(db: D1Database, q: TelemetryQuery & { metric?: string }) {
  const { where, params } = telemetryWhere({ runId: q.runId, service: q.service }, "start_ts");
  if (q.metric) (where.push("metric = ?"), params.push(q.metric));
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const { results } = await db.prepare(`SELECT * FROM metric_series ${clause} ORDER BY service, metric LIMIT 200`).bind(...params).all<Row>();
  return results.map(mapSeries);
}

export async function allSpansForRun(db: D1Database, runId: string) {
  const { results } = await db.prepare("SELECT * FROM spans WHERE run_id = ? ORDER BY start_ts").bind(runId).all<Row>();
  return results.map(mapSpan);
}

export async function getTrace(db: D1Database, traceId: string) {
  const { results } = await db.prepare("SELECT * FROM spans WHERE trace_id = ? ORDER BY start_ts").bind(traceId).all<Row>();
  return results.map(mapSpan);
}

export async function listTraceSummaries(db: D1Database, q: TelemetryQuery & { status?: "ok" | "error"; limit: number }): Promise<TraceSummary[]> {
  const { where, params } = telemetryWhere({ runId: q.runId, from: q.from, to: q.to }, "start_ts");
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const having: string[] = [];
  const havingParams: unknown[] = [];
  if (q.service) (having.push("SUM(CASE WHEN service = ? THEN 1 ELSE 0 END) > 0"), havingParams.push(q.service));
  if (q.status === "error") having.push("SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) > 0");
  if (q.status === "ok") having.push("SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) = 0");
  const { results } = await db
    .prepare(
      `SELECT trace_id, run_id, MIN(start_ts) AS start_ts, COUNT(*) AS span_count, SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS error_count,
              MAX(CASE WHEN parent_id IS NULL THEN duration_ms END) AS duration_ms,
              MAX(CASE WHEN parent_id IS NULL THEN service END) AS root_service,
              MAX(CASE WHEN parent_id IS NULL THEN operation END) AS root_operation,
              GROUP_CONCAT(DISTINCT service) AS services
       FROM spans ${clause} GROUP BY trace_id, run_id ${having.length ? `HAVING ${having.join(" AND ")}` : ""}
       ORDER BY start_ts DESC LIMIT ?`,
    )
    .bind(...params, ...havingParams, q.limit)
    .all<Row>();
  return results.map((r) => ({
    traceId: r.trace_id as string,
    runId: r.run_id as string,
    rootService: (r.root_service as string) ?? "",
    rootOperation: (r.root_operation as string) ?? "",
    startTs: r.start_ts as number,
    durationMs: (r.duration_ms as number) ?? 0,
    spanCount: r.span_count as number,
    errorCount: r.error_count as number,
    services: String(r.services ?? "").split(",").filter(Boolean),
  }));
}

export async function queryDeployments(db: D1Database, q: TelemetryQuery & { limit: number }) {
  const { where, params } = telemetryWhere(q, "ts");
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const { results } = await db.prepare(`SELECT * FROM deployments ${clause} ORDER BY ts DESC LIMIT ?`).bind(...params, q.limit).all<Row>();
  return results.map(mapDeployment);
}

export async function latestSeriesPerService(db: D1Database) {
  // Latest run's series is the "current" state of each service.
  const { results } = await db
    .prepare(
      `SELECT m.* FROM metric_series m JOIN (SELECT id AS run_id FROM simulation_runs ORDER BY anchor_ts DESC LIMIT 1) r ON r.run_id = m.run_id WHERE m.metric IN ('error_rate','latency_p95','request_rate')`,
    )
    .all<Row>()
    .catch(() => ({ results: [] as Row[] }));
  return results.map(mapSeries);
}

// ---------------------------------------------------------------------------
// Simulation runs
// ---------------------------------------------------------------------------

export function runInsertStmt(db: D1Database, run: { id: string; scenario: string; seed: number; anchorTs: number; groundTruth: GroundTruth; createdAt: number }) {
  return db.prepare("INSERT INTO simulation_runs (id, scenario, seed, anchor_ts, ground_truth_json, created_at) VALUES (?,?,?,?,?,?)").bind(run.id, run.scenario, run.seed, run.anchorTs, JSON.stringify(run.groundTruth), run.createdAt);
}

export async function getGroundTruth(db: D1Database, runId: string | null): Promise<GroundTruth | null> {
  if (!runId) return null;
  const r = await db.prepare("SELECT ground_truth_json FROM simulation_runs WHERE id = ?").bind(runId).first<{ ground_truth_json: string }>();
  return r ? safeJson<GroundTruth | null>(r.ground_truth_json, null) : null;
}

export async function countRecentRuns(db: D1Database, sinceTs: number) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM simulation_runs WHERE created_at >= ? AND id NOT LIKE 'seed-%'").bind(sinceTs).first<{ n: number }>();
  return r?.n ?? 0;
}

/** Keeps storage bounded: deletes the oldest user-triggered runs (and their incidents) beyond `keep`. */
export async function pruneRuns(db: D1Database, keep: number) {
  const { results } = await db.prepare("SELECT id FROM simulation_runs WHERE id NOT LIKE 'seed-%' ORDER BY created_at DESC LIMIT -1 OFFSET ?").bind(keep).all<{ id: string }>();
  for (const { id } of results) {
    const incidents = await db.prepare("SELECT id FROM incidents WHERE run_id = ?").bind(id).all<{ id: string }>();
    const stmts: D1PreparedStatement[] = [];
    for (const inc of incidents.results) {
      for (const t of ["incident_events", "investigations", "remediation_actions"]) stmts.push(db.prepare(`DELETE FROM ${t} WHERE incident_id = ?`).bind(inc.id));
      stmts.push(db.prepare("DELETE FROM incidents WHERE id = ?").bind(inc.id));
    }
    for (const t of ["logs", "metric_series", "spans", "deployments"]) stmts.push(db.prepare(`DELETE FROM ${t} WHERE run_id = ?`).bind(id));
    stmts.push(db.prepare("DELETE FROM simulation_runs WHERE id = ?").bind(id));
    await db.batch(stmts);
  }
  return results.length;
}

// ---------------------------------------------------------------------------
// Investigations
// ---------------------------------------------------------------------------

export async function insertInvestigation(db: D1Database, inv: { id: string; incidentId: string; startedAt: number }) {
  await db.prepare("INSERT INTO investigations (id, incident_id, status, engine, started_at) VALUES (?,?,'running','rule-based',?)").bind(inv.id, inv.incidentId, inv.startedAt).run();
}

export function saveInvestigationStmt(db: D1Database, report: InvestigationReport) {
  const top = report.hypotheses[0];
  return db
    .prepare("UPDATE investigations SET status = ?, engine = ?, model = ?, completed_at = ?, top_hypothesis = ?, top_service = ?, top_confidence = ?, matched_ground_truth = ?, report_json = ?, error = ? WHERE id = ?")
    .bind(report.status, report.engine, report.model, report.completedAt, top?.title ?? null, top?.service ?? null, top?.confidence ?? null, report.evaluation ? (report.evaluation.topMatched ? 1 : 0) : null, JSON.stringify(report), report.error ?? null, report.id);
}

export function insertCompletedInvestigationStmt(db: D1Database, report: InvestigationReport) {
  const top = report.hypotheses[0];
  return db
    .prepare("INSERT INTO investigations (id, incident_id, status, engine, model, started_at, completed_at, top_hypothesis, top_service, top_confidence, matched_ground_truth, report_json, error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(report.id, report.incidentId, report.status, report.engine, report.model, report.startedAt, report.completedAt, top?.title ?? null, top?.service ?? null, top?.confidence ?? null, report.evaluation ? (report.evaluation.topMatched ? 1 : 0) : null, JSON.stringify(report), report.error ?? null);
}

export async function getInvestigation(db: D1Database, id: string): Promise<InvestigationReport | null> {
  const r = await db.prepare("SELECT report_json, status, id, incident_id, started_at, error FROM investigations WHERE id = ?").bind(id).first<Row>();
  if (!r) return null;
  return safeJson<InvestigationReport | null>(r.report_json as string, null);
}

export async function listInvestigations(db: D1Database, f: { incidentId?: string; q?: string; engine?: string; matched?: boolean; limit: number; offset: number }) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.incidentId) (where.push("v.incident_id = ?"), params.push(f.incidentId));
  if (f.q) {
    where.push("(v.top_hypothesis LIKE ? OR i.title LIKE ? OR v.incident_id LIKE ?)");
    params.push(`%${f.q}%`, `%${f.q}%`, `%${f.q}%`);
  }
  if (f.engine) (where.push("v.engine = ?"), params.push(f.engine));
  if (f.matched !== undefined) (where.push("v.matched_ground_truth = ?"), params.push(f.matched ? 1 : 0));
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [{ results }, count] = await Promise.all([
    db
      .prepare(`SELECT v.id, v.incident_id, v.status, v.engine, v.model, v.started_at, v.completed_at, v.top_hypothesis, v.top_service, v.top_confidence, v.matched_ground_truth, i.title AS incident_title, i.severity FROM investigations v LEFT JOIN incidents i ON i.id = v.incident_id ${clause} ORDER BY v.started_at DESC LIMIT ? OFFSET ?`)
      .bind(...params, f.limit, f.offset)
      .all<Row>(),
    db.prepare(`SELECT COUNT(*) AS n FROM investigations v LEFT JOIN incidents i ON i.id = v.incident_id ${clause}`).bind(...params).first<{ n: number }>(),
  ]);
  return { items: results.map(mapInvestigationSummary), total: count?.n ?? 0, limit: f.limit, offset: f.offset };
}

// ---------------------------------------------------------------------------
// Remediation
// ---------------------------------------------------------------------------

export function remediationInsertStmts(db: D1Database, actions: RemediationAction[]) {
  return bulkInsert(
    db,
    "remediation_actions",
    ["id", "incident_id", "investigation_id", "hypothesis_id", "kind", "title", "description", "service", "risk", "command_preview", "status", "approved_by", "approved_at", "executed_at", "result", "created_at"],
    actions.map((a) => [a.id, a.incidentId, a.investigationId, a.hypothesisId, a.kind, a.title, a.description, a.service, a.risk, a.commandPreview, a.status, a.approvedBy, a.approvedAt, a.executedAt, a.result, a.createdAt]),
  );
}

export async function listRemediations(db: D1Database, incidentId: string) {
  const { results } = await db.prepare("SELECT * FROM remediation_actions WHERE incident_id = ? ORDER BY created_at DESC, rowid ASC").bind(incidentId).all<Row>();
  return results.map(mapRemediation);
}

export async function getRemediation(db: D1Database, id: string) {
  const r = await db.prepare("SELECT * FROM remediation_actions WHERE id = ?").bind(id).first<Row>();
  return r ? mapRemediation(r) : null;
}

// ---------------------------------------------------------------------------
// Meta
// ---------------------------------------------------------------------------

export async function getMeta(db: D1Database, key: string) {
  const r = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first<{ value: string }>();
  return r?.value ?? null;
}

export async function setMeta(db: D1Database, key: string, value: string) {
  await db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
}

/** Atomically claims a key; returns true for exactly one caller. */
export async function claimMeta(db: D1Database, key: string, value: string) {
  const r = await db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").bind(key, value).run();
  return (r.meta?.changes ?? 0) > 0;
}
