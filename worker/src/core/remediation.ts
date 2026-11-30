import type { RemediationAction } from "../../../shared/types";
import * as repo from "../db/repo";
import { HttpError } from "../lib/http";

const FIX_KINDS = new Set<RemediationAction["kind"]>(["rollback", "restart", "kill_query", "scale"]);

async function load(db: D1Database, id: string) {
  const a = await repo.getRemediation(db, id);
  if (!a) throw new HttpError(404, `Remediation action ${id} not found`);
  return a;
}

/**
 * Human approval gate. The approver must type the action id as confirmation —
 * a deliberate friction step so that nothing is approved by an accidental click.
 */
export async function approve(db: D1Database, id: string, approver: string, confirm: string, now: number = Date.now()) {
  const a = await load(db, id);
  if (a.status !== "proposed") throw new HttpError(409, `Action is ${a.status}; only proposed actions can be approved`);
  if (confirm !== a.id) throw new HttpError(400, "Confirmation text must exactly match the action id");
  const ts = now;
  await db.batch([
    db.prepare("UPDATE remediation_actions SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND status = 'proposed'").bind(approver, ts, id),
    repo.eventStmt(db, { incidentId: a.incidentId, ts, type: "remediation", message: `Remediation approved by ${approver}: ${a.title}`, actor: approver, data: { actionId: id, risk: a.risk } }),
  ]);
  return load(db, id);
}

export async function reject(db: D1Database, id: string, actor: string, reason?: string) {
  const a = await load(db, id);
  if (a.status === "executed") throw new HttpError(409, "Executed actions cannot be rejected");
  if (a.status === "rejected") throw new HttpError(409, "Action is already rejected");
  const ts = Date.now();
  await db.batch([
    db.prepare("UPDATE remediation_actions SET status = 'rejected', result = ? WHERE id = ?").bind(reason ? `Rejected: ${reason}` : "Rejected", id),
    repo.eventStmt(db, { incidentId: a.incidentId, ts, type: "remediation", message: `Remediation rejected by ${actor}: ${a.title}${reason ? ` (${reason})` : ""}`, actor, data: { actionId: id } }),
  ]);
  return load(db, id);
}

/**
 * Executes an APPROVED action in simulation only. No command is ever run against real infrastructure.
 * For simulated incidents the outcome is derived from the scenario's ground truth, so operators can
 * see the consequence of picking the right (or wrong) remediation.
 */
export async function executeSimulated(db: D1Database, id: string, actor: string, now: number = Date.now()) {
  const a = await load(db, id);
  if (a.status !== "approved") throw new HttpError(409, `Action must be approved before execution (current: ${a.status})`);
  const incident = await repo.getIncident(db, a.incidentId);
  if (!incident) throw new HttpError(404, "Incident not found");
  const gt = await repo.getGroundTruth(db, incident.runId);
  const ts = now;
  let result: string;
  let mitigates = false;
  if (!FIX_KINDS.has(a.kind)) {
    result = `SIMULATED read-only check recorded. Would run: ${a.commandPreview}`;
  } else if (gt && gt.service === a.service) {
    mitigates = true;
    result = `SIMULATED: action targets the actual root cause (${gt.service}). Symptoms return to baseline in the simulation. No real infrastructure was changed.`;
  } else {
    result = `SIMULATED: action applied to ${a.service}, but symptoms persist in the simulation — this service is not the root cause. No real infrastructure was changed.`;
  }
  const stmts = [
    db.prepare("UPDATE remediation_actions SET status = 'executed', executed_at = ?, result = ? WHERE id = ? AND status = 'approved'").bind(ts, result, id),
    repo.eventStmt(db, { incidentId: a.incidentId, ts, type: "remediation", message: `Remediation executed (simulated) by ${actor}: ${a.title} — ${mitigates ? "symptoms cleared" : FIX_KINDS.has(a.kind) ? "no improvement" : "check recorded"}`, actor, data: { actionId: id, simulated: true, mitigates } }),
  ];
  if (mitigates && incident.status !== "resolved" && incident.status !== "mitigated") {
    stmts.push(db.prepare("UPDATE incidents SET status = 'mitigated', updated_at = ? WHERE id = ?").bind(ts + 1, incident.id));
    stmts.push(repo.eventStmt(db, { incidentId: incident.id, ts: ts + 1, type: "status_change", message: `Status changed ${incident.status} → mitigated (simulated remediation)`, actor, data: { from: incident.status, to: "mitigated" } }));
  }
  await db.batch(stmts);
  return { action: await load(db, id), mitigated: mitigates };
}
