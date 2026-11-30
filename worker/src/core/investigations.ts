import type { Incident, InvestigationEvent, InvestigationReport, RemediationAction } from "../../../shared/types";
import * as repo from "../db/repo";
import type { Env } from "../env";
import { randomId } from "../lib/ids";
import { HttpError } from "../lib/http";
import type { AiRunner } from "../investigation/ai";
import type { InvestigationInput } from "../investigation/context";
import { investigate } from "../investigation/engine";

export function resolveAi(env: Env): { ai: AiRunner | null; model: string | null; reason: string | null } {
  if (env.AI_ENABLED === "false") return { ai: null, model: null, reason: "AI disabled by configuration (AI_ENABLED=false); rule-based engine only." };
  if (!env.AI) return { ai: null, model: null, reason: "No Workers AI binding configured; rule-based engine only." };
  const model = env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const binding = env.AI as unknown as { run: (m: string, i: Record<string, unknown>) => Promise<unknown> };
  return { ai: { run: (m, i) => binding.run(m, i) }, model, reason: null };
}

export async function loadInvestigationInput(db: D1Database, incident: Incident): Promise<InvestigationInput> {
  const [services, dependencies] = await Promise.all([repo.listServices(db), repo.listDependencies(db)]);
  if (incident.runId) {
    const [logs, series, spans, deployments] = await Promise.all([
      repo.allLogsForRun(db, incident.runId),
      repo.querySeries(db, { runId: incident.runId }),
      repo.allSpansForRun(db, incident.runId),
      repo.queryDeployments(db, { runId: incident.runId, limit: 100 }),
    ]);
    return { incident, services, dependencies, logs, series, spans, deployments };
  }
  // Non-simulated incidents: fall back to a time-window query across all telemetry.
  const from = incident.startedAt - 2 * 3600_000;
  const to = incident.detectedAt + 30 * 60_000;
  const [logs, deployments] = await Promise.all([repo.queryLogs(db, { from, to, limit: 2000 }), repo.queryDeployments(db, { from, to, limit: 100 })]);
  return { incident, services, dependencies, logs: logs.items, series: [], spans: [], deployments };
}

export interface RunOptions {
  onEvent?: (e: InvestigationEvent) => void | Promise<void>;
  actor?: string;
  /** Use rule-based only (e.g. bulk seeding). */
  forceRuleBased?: boolean;
  persistAsNew?: boolean;
  now?: () => number;
  updateIncidentStatus?: boolean;
}

/** Runs a full investigation for an incident and persists the report, remediation proposals and timeline events. */
export async function runInvestigation(env: Env, incidentId: string, opts: RunOptions = {}): Promise<InvestigationReport> {
  const db = env.DB;
  const incident = await repo.getIncident(db, incidentId);
  if (!incident) throw new HttpError(404, `Incident ${incidentId} not found`);
  const id = randomId("inv");
  const now = opts.now ?? Date.now;
  const startedAt = now();
  if (!opts.persistAsNew) await repo.insertInvestigation(db, { id, incidentId, startedAt });
  if (opts.updateIncidentStatus !== false && incident.status === "open") {
    await db.batch([
      db.prepare("UPDATE incidents SET status = 'investigating', updated_at = ? WHERE id = ?").bind(startedAt, incidentId),
      repo.eventStmt(db, { incidentId, ts: startedAt, type: "status_change", message: "Status changed open → investigating (investigation started)", actor: opts.actor ?? "tracemind", data: { from: "open", to: "investigating" } }),
    ]);
    incident.status = "investigating";
  }
  const { ai, model, reason } = opts.forceRuleBased ? { ai: null, model: null, reason: "Seeded history: rule-based engine (AI is used for interactive investigations)." } : resolveAi(env);
  const groundTruth = await repo.getGroundTruth(db, incident.runId);
  const report = await investigate({
    investigationId: id,
    incidentId,
    loadInput: () => loadInvestigationInput(db, incident),
    ai,
    aiModel: model,
    aiUnavailableReason: reason,
    groundTruth,
    onEvent: opts.onEvent,
    now,
  });
  const ts = report.completedAt ?? now();
  const stmts: D1PreparedStatement[] = [opts.persistAsNew ? repo.insertCompletedInvestigationStmt(db, report) : repo.saveInvestigationStmt(db, report)];
  const top = report.hypotheses[0];
  stmts.push(
    repo.eventStmt(db, {
      incidentId,
      ts,
      type: "investigation",
      message:
        report.status === "completed"
          ? `Investigation ${id} completed (${report.engine}${report.model ? `, ${report.model}` : ""}): ${top ? `${top.title} — ${Math.round(top.confidence * 100)}%` : "no hypothesis met the evidence threshold"}`
          : `Investigation ${id} failed: ${report.error}`,
      actor: opts.actor ?? "tracemind",
      data: { investigationId: id, engine: report.engine },
    }),
  );
  if (report.status === "completed" && report.remediations.length) {
    const actions: RemediationAction[] = report.remediations.map((r, i) => ({
      id: `${id}-r${i + 1}`,
      incidentId,
      investigationId: id,
      hypothesisId: r.hypothesisId,
      kind: r.kind,
      title: r.title,
      description: r.description,
      service: r.service,
      risk: r.risk,
      commandPreview: r.commandPreview,
      status: "proposed",
      approvedBy: null,
      approvedAt: null,
      executedAt: null,
      result: null,
      createdAt: ts,
    }));
    stmts.push(...repo.remediationInsertStmts(db, actions));
  }
  if (opts.updateIncidentStatus !== false && report.status === "completed" && (incident.status === "open" || incident.status === "investigating")) {
    const to = top && top.confidence >= 0.5 ? "identified" : "investigating";
    if (to !== incident.status) {
      stmts.push(db.prepare("UPDATE incidents SET status = ?, updated_at = ? WHERE id = ?").bind(to, ts, incidentId));
      stmts.push(repo.eventStmt(db, { incidentId, ts: ts + 1, type: "status_change", message: `Status changed ${incident.status} → ${to} (investigation result)`, actor: "tracemind", data: { from: incident.status, to } }));
    }
  }
  await repo.runBatches(db, stmts);
  return report;
}
