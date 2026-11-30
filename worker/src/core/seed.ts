import type { IncidentStatus, ScenarioKey } from "../../../shared/types";
import { DEPENDENCIES, SERVICES } from "../catalog";
import * as repo from "../db/repo";
import type { Env } from "../env";
import { createSimulatedIncident } from "./incidents";
import { runInvestigation } from "./investigations";
import * as remediation from "./remediation";

const HOUR = 3600_000;
const MIN = 60_000;

interface SeedItem {
  scenario: ScenarioKey;
  seed: number;
  /** anchor = seedBase - agoMs */
  agoMs: number;
  status: IncidentStatus;
  mttrMin?: number;
  investigate: boolean;
  remediate?: boolean;
}

/** Deterministic demo history: 9 resolved incidents over two weeks + 2 active ones. All clearly simulated. */
export const SEED_PLAN: SeedItem[] = [
  { scenario: "db-latency-spike", seed: 101, agoMs: 13 * 24 * HOUR + 5 * HOUR, status: "resolved", mttrMin: 94, investigate: true, remediate: true },
  { scenario: "bad-deploy", seed: 102, agoMs: 11 * 24 * HOUR + 2 * HOUR, status: "resolved", mttrMin: 31, investigate: true, remediate: true },
  { scenario: "cache-failure", seed: 103, agoMs: 10 * 24 * HOUR + 9 * HOUR, status: "resolved", mttrMin: 67, investigate: true, remediate: true },
  { scenario: "bad-deploy", seed: 104, agoMs: 8 * 24 * HOUR + 3 * HOUR, status: "resolved", mttrMin: 22, investigate: true, remediate: true },
  { scenario: "db-latency-spike", seed: 105, agoMs: 6 * 24 * HOUR + 7 * HOUR, status: "resolved", mttrMin: 118, investigate: true },
  { scenario: "cache-failure", seed: 106, agoMs: 5 * 24 * HOUR + 1 * HOUR, status: "resolved", mttrMin: 49, investigate: true, remediate: true },
  { scenario: "bad-deploy", seed: 107, agoMs: 3 * 24 * HOUR + 6 * HOUR, status: "resolved", mttrMin: 27, investigate: true, remediate: true },
  { scenario: "db-latency-spike", seed: 108, agoMs: 2 * 24 * HOUR + 4 * HOUR, status: "resolved", mttrMin: 73, investigate: true, remediate: true },
  { scenario: "cache-failure", seed: 109, agoMs: 1 * 24 * HOUR + 2 * HOUR, status: "resolved", mttrMin: 58, investigate: true },
  { scenario: "cache-failure", seed: 110, agoMs: 3 * HOUR, status: "identified", investigate: true },
  { scenario: "bad-deploy", seed: 111, agoMs: 4 * MIN, status: "open", investigate: false },
];

const ITEMS_PER_CALL = 2;

export async function seedStatus(db: D1Database) {
  const [seededAt, base] = await Promise.all([repo.getMeta(db, "seeded_at"), repo.getMeta(db, "seed_base")]);
  const done = await db.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'seed_item_%'").first<{ n: number }>();
  return { seededAt: seededAt ? Number(seededAt) : null, base: base ? Number(base) : null, claimed: done?.n ?? 0, total: SEED_PLAN.length };
}

/**
 * Incremental, idempotent seeding: each call processes at most ITEMS_PER_CALL plan items, claimed atomically
 * via INSERT OR IGNORE so concurrent callers never duplicate work. Keeps per-request CPU small (free plan friendly).
 */
export async function seedStep(env: Env): Promise<{ done: boolean; processed: number; total: number; claimed: number }> {
  const db = env.DB;
  const existing = await repo.getMeta(db, "seeded_at");
  if (existing) return { done: true, processed: 0, total: SEED_PLAN.length, claimed: SEED_PLAN.length };
  if (await repo.claimMeta(db, "seed_catalog", String(Date.now()))) {
    await repo.runBatches(db, [
      ...repo.bulkInsert(db, "services", ["id", "name", "kind", "team", "tier", "description", "runtime", "version"], SERVICES.map((s) => [s.id, s.name, s.kind, s.team, s.tier, s.description, s.runtime, s.version]), "INSERT OR REPLACE"),
      ...repo.bulkInsert(db, "service_dependencies", ["source", "target", "protocol"], DEPENDENCIES.map((d) => [d.source, d.target, d.protocol]), "INSERT OR REPLACE"),
    ]);
    await repo.setMeta(db, "seed_base", String(Date.now()));
  }
  const base = Number((await repo.getMeta(db, "seed_base")) ?? Date.now());
  let processed = 0;
  for (let i = 0; i < SEED_PLAN.length && processed < ITEMS_PER_CALL; i++) {
    if (!(await repo.claimMeta(db, `seed_item_${i}`, String(Date.now())))) continue;
    await seedItem(env, i, SEED_PLAN[i], base);
    processed++;
  }
  const status = await seedStatus(db);
  if (status.claimed >= SEED_PLAN.length) {
    // All items claimed; the last finisher marks completion (items may still be finishing in parallel calls).
    const finished = await db.prepare("SELECT COUNT(*) AS n FROM simulation_runs WHERE id LIKE 'seed-%'").first<{ n: number }>();
    if ((finished?.n ?? 0) >= SEED_PLAN.length) await repo.claimMeta(db, "seeded_at", String(Date.now()));
  }
  const seededAt = await repo.getMeta(db, "seeded_at");
  return { done: Boolean(seededAt), processed, total: SEED_PLAN.length, claimed: status.claimed };
}

async function seedItem(env: Env, index: number, item: SeedItem, base: number) {
  const db = env.DB;
  const anchorTs = base - item.agoMs;
  const incident = await createSimulatedIncident(db, item.scenario, {
    runId: `seed-${index}`,
    seed: item.seed,
    anchorTs,
    status: "open",
    createdAt: anchorTs,
    actor: "tracemind-detector",
  });
  let clock = incident.detectedAt + 3 * MIN;
  const tick = (ms: number) => () => (clock += ms);
  if (item.investigate) {
    await runInvestigation(env, incident.id, { forceRuleBased: true, actor: "on-call (seed)", now: tick(1500), updateIncidentStatus: true });
  }
  if (item.status === "resolved" || item.remediate) {
    const actions = await repo.listRemediations(db, incident.id);
    const fix = actions.find((a) => a.kind === "rollback" || a.kind === "restart" || a.kind === "kill_query");
    if (item.remediate && fix) {
      await remediation.approve(db, fix.id, "on-call (seed)", fix.id, (clock += 6 * MIN));
      await remediation.executeSimulated(db, fix.id, "on-call (seed)", (clock += 2 * MIN));
    }
  }
  if (item.status === "resolved") {
    const resolvedAt = incident.detectedAt + (item.mttrMin ?? 45) * MIN;
    await db.batch([
      db.prepare("UPDATE incidents SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?").bind(resolvedAt, resolvedAt, incident.id),
      repo.eventStmt(db, { incidentId: incident.id, ts: resolvedAt, type: "status_change", message: "Status changed → resolved: customer impact ended, monitors green for 15 min", actor: "on-call (seed)", data: { to: "resolved" } }),
    ]);
  }
}

export async function resetAll(env: Env) {
  const db = env.DB;
  const tables = ["remediation_actions", "investigations", "incident_events", "incidents", "logs", "metric_series", "spans", "deployments", "simulation_runs", "service_dependencies", "services", "meta"];
  await db.batch(tables.map((t) => db.prepare(`DELETE FROM ${t}`)));
}
