import type { Incident, IncidentStatus, ScenarioKey } from "../../../shared/types";
import * as repo from "../db/repo";
import { HttpError } from "../lib/http";
import { simulateIncident } from "../simulation/pipeline";

export const ALLOWED_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  open: ["investigating", "identified", "mitigated", "resolved"],
  investigating: ["identified", "mitigated", "resolved"],
  identified: ["investigating", "mitigated", "resolved"],
  mitigated: ["investigating", "resolved"],
  resolved: ["open"],
};

export function assertTransition(from: IncidentStatus, to: IncidentStatus) {
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new HttpError(409, `Invalid status transition ${from} → ${to}. Allowed: ${ALLOWED_TRANSITIONS[from].join(", ") || "none"}`);
  }
}

export interface CreateSimulatedOptions {
  runId: string;
  seed: number;
  anchorTs: number;
  status?: IncidentStatus;
  resolvedAt?: number | null;
  createdAt?: number;
  actor?: string;
}

/** Generates telemetry for a scenario replay, evaluates monitors and persists the resulting incident. */
export async function createSimulatedIncident(db: D1Database, scenario: ScenarioKey, o: CreateSimulatedOptions): Promise<Incident> {
  const sim = simulateIncident(scenario, o.runId, o.seed, o.anchorTs);
  // The UNIQUE constraint on incidents.number rejects a concurrent duplicate; the caller gets a 500 and can retry.
  const number = await repo.nextIncidentNumber(db);
  const now = o.createdAt ?? Date.now();
  const incident: Incident = {
    ...sim.incident,
    id: `INC-${number}`,
    number,
    status: o.status ?? "open",
    resolvedAt: o.resolvedAt ?? null,
    createdAt: sim.incident.detectedAt,
    updatedAt: now,
  };
  const stmts: D1PreparedStatement[] = [
    repo.runInsertStmt(db, { id: o.runId, scenario, seed: o.seed, anchorTs: o.anchorTs, groundTruth: sim.groundTruth, createdAt: now }),
    ...repo.telemetryInsertStmts(db, sim.telemetry),
    repo.insertIncidentStmt(db, incident),
  ];
  for (const d of sim.telemetry.deployments) {
    stmts.push(repo.eventStmt(db, { incidentId: incident.id, ts: d.ts, type: "deployment", message: `${d.changeType === "config" ? "Config change" : "Deployed"} ${d.service} ${d.version} — "${d.commitMessage}"`, actor: d.author, data: { deploymentId: d.id } }));
  }
  for (const s of sim.incident.detection) {
    stmts.push(repo.eventStmt(db, { incidentId: incident.id, ts: s.firedAt, type: "alert", message: `Alert ${s.rule} fired on ${s.service} (${s.metric} = ${s.observed}${s.unit === "%" ? "%" : " " + s.unit})`, actor: "monitor", data: { ...s } }));
  }
  stmts.push(repo.eventStmt(db, { incidentId: incident.id, ts: incident.detectedAt, type: "detected", message: `Incident opened: ${incident.title}`, actor: o.actor ?? "tracemind-detector", data: { scenario, simulated: true } }));
  await repo.runBatches(db, stmts);
  return incident;
}

export async function changeStatus(db: D1Database, id: string, to: IncidentStatus, actor: string, note?: string) {
  const inc = await repo.getIncident(db, id);
  if (!inc) throw new HttpError(404, `Incident ${id} not found`);
  if (inc.status === to) throw new HttpError(409, `Incident is already ${to}`);
  assertTransition(inc.status, to);
  const ts = Date.now();
  await repo.updateIncidentStatus(db, id, to, ts);
  await repo.eventStmt(db, { incidentId: id, ts, type: "status_change", message: `Status changed ${inc.status} → ${to}${note ? `: ${note}` : ""}`, actor, data: { from: inc.status, to } }).run();
  return repo.getIncident(db, id);
}
