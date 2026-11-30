import type { EvidenceRef, Finding, Hypothesis, HypothesisCategory, RuledOut } from "../../../shared/types";
import type { WorkingState } from "./context";
import { dependentsOf } from "./topology";
import { clamp, fmtNum, minutes, round } from "./stats";

interface Candidate {
  category: HypothesisCategory;
  service: string;
  title: string;
  supporting: EvidenceRef[];
  contradictory: EvidenceRef[];
  extraRelated: string[];
}

const ONSET_TOLERANCE_MS = 60_000;

function ev(f: Finding | undefined, weight: number, reason: string): EvidenceRef | null {
  if (!f) return null;
  return { findingId: f.id, weight: round(weight * (0.5 + 0.5 * f.strength)), reason };
}

function push(list: EvidenceRef[], ref: EvidenceRef | null) {
  if (ref && !list.some((r) => r.findingId === ref.findingId)) list.push(ref);
}

export function synthesize(state: WorkingState): { hypotheses: Hypothesis[]; ruledOut: RuledOut[] } {
  const { input, findings } = state;
  const svcKind = (id: string) => input.services.find((s) => s.id === id)?.kind ?? "service";
  const byKind = (service: string, kind: string) => findings.filter((f) => f.service === service && f.kind === kind);
  const anomaly = (service: string, metric: string) => state.anomalies.find((a) => a.service === service && a.metric === metric);
  const unhealthyOnset = (service: string) => {
    const xs = state.anomalies.filter((a) => a.service === service && a.unhealthy).map((a) => a.onset);
    return xs.length ? Math.min(...xs) : null;
  };
  const firstUnhealthyFinding = (service: string) => state.anomalies.find((a) => a.service === service && a.unhealthy)?.finding;
  const globalOnset = state.onset;
  const isEarliest = (service: string) => {
    const o = unhealthyOnset(service);
    return o !== null && globalOnset !== null && o <= globalOnset + ONSET_TOLERANCE_MS;
  };
  const logFindings = (service: string) => state.logGroups.filter((g) => g.service === service && g.finding);
  const peerMentions = (service: string) => state.logGroups.filter((g) => g.finding && g.service !== service && g.peers.includes(service));
  const earlierElsewhere = (service: string): Finding | undefined => {
    const own = unhealthyOnset(service);
    if (own === null) return undefined;
    // An unhealthy change that started >= 2 min earlier on a service that `service` does not call (i.e. not explained as our own dependency).
    return state.anomalies.find((a) => a.unhealthy && a.service !== service && a.onset <= own - 2 * 60_000)?.finding;
  };

  const candidates: Candidate[] = [];

  // --- Database saturation -------------------------------------------------
  for (const svc of state.anomalousServices) {
    if (svcKind(svc) !== "database") continue;
    const c: Candidate = { category: "database_saturation", service: svc, title: `Database saturation on ${svc}`, supporting: [], contradictory: [], extraRelated: [] };
    const lat = anomaly(svc, "latency_p95");
    if (lat?.unhealthy) push(c.supporting, ev(lat.finding, 2, `Query latency p95 rose ${fmtNum(lat.ratio)}× over baseline.`));
    const conn = anomaly(svc, "active_connections");
    if (conn?.unhealthy) push(c.supporting, ev(conn.finding, conn.finding.kind === "saturation" ? 1.5 : 0.8, conn.finding.kind === "saturation" ? "Connection pool reached capacity." : "Active connections climbed well above baseline."));
    const cpu = anomaly(svc, "cpu");
    if (cpu?.unhealthy) push(c.supporting, ev(cpu.finding, 0.5, `CPU rose to ${fmtNum(cpu.peak)}%.`));
    const own = logFindings(svc);
    const slow = own.find((g) => g.tags.includes("slow_query"));
    const exhaustion = own.find((g) => g.tags.includes("connection_exhaustion"));
    if (slow) {
      push(c.supporting, ev(slow.finding!, 1.5, `Slow-query log signature appeared (${slow.incidentCount}×).`));
      c.title = conn?.finding.kind === "saturation" || exhaustion ? `Database saturation on ${svc}: slow queries exhausting connections` : `Database degradation on ${svc}: slow queries`;
    }
    if (exhaustion) push(c.supporting, ev(exhaustion.finding!, 1, "The database itself reports connection-slot exhaustion."));
    const callers = peerMentions(svc).filter((g) => g.tags.some((t) => t === "connection_exhaustion" || t === "timeout"));
    if (callers[0]) push(c.supporting, ev(callers[0].finding!, 1, `Callers (${[...new Set(callers.map((g) => g.service))].join(", ")}) report pool exhaustion/timeouts against ${svc}.`));
    push(c.supporting, ev(byKind(svc, "latency_hotspot")[0], 1.5, "Traces show the added latency is spent inside database spans."));
    push(c.supporting, ev(byKind(svc, "error_origin")[0], 1, "Failing traces bottom out in database spans (statement timeouts)."));
    push(c.supporting, ev(byKind(svc, "root_candidate")[0], 1, "Unhealthy while having no unhealthy dependencies."));
    if (isEarliest(svc)) push(c.supporting, ev(firstUnhealthyFinding(svc), 1, "Earliest unhealthy signal in the incident window."));
    const rps = anomaly(svc, "request_rate");
    if (rps && rps.direction === "down") push(c.supporting, ev(rps.finding, 0.8, "Throughput fell while latency rose — an internal bottleneck, not excess load."));
    if (rps && rps.direction === "up" && rps.ratio >= 1.8)
      push(c.contradictory, ev(rps.finding, 2.5, `Query volume rose ${fmtNum(rps.ratio)}×: the database is being overloaded by callers, so the trigger is likely upstream.`));
    const earlier = earlierElsewhere(svc);
    if (earlier) push(c.contradictory, ev(earlier, 1.5, `${earlier.service} changed ${minutes((unhealthyOnset(svc) ?? 0) - (earlier.ts ?? 0))} earlier.`));
    if (slow) c.extraRelated.push(...slow.logIds.slice(0, 3));
    candidates.push(c);
  }

  // --- Cache failure -------------------------------------------------------
  for (const svc of state.anomalousServices) {
    if (svcKind(svc) !== "cache") continue;
    const c: Candidate = { category: "cache_failure", service: svc, title: `Cache failure on ${svc}`, supporting: [], contradictory: [], extraRelated: [] };
    const hit = anomaly(svc, "hit_ratio");
    if (hit?.unhealthy) push(c.supporting, ev(hit.finding, 2.5, `Cache hit ratio collapsed from ${fmtNum(hit.baseline)}% to ${fmtNum(hit.peak)}%.`));
    const err = anomaly(svc, "error_rate");
    if (err?.unhealthy) push(c.supporting, ev(err.finding, 1, "Cache command errors spiked."));
    const mem = anomaly(svc, "memory_used");
    if (mem?.unhealthy) push(c.supporting, ev(mem.finding, 1, `Memory climbed to ${fmtNum(mem.peak)}% before the failure (precursor).`));
    for (const g of logFindings(svc).filter((g) => g.tags.some((t) => t === "memory_pressure" || t === "restart")).slice(0, 2))
      push(c.supporting, ev(g.finding!, 1, `Cache log: "${g.sample.slice(0, 70)}".`));
    const refused = peerMentions(svc).filter((g) => g.tags.includes("connection_refused") || /cache miss/i.test(g.sample));
    refused.slice(0, 2).forEach((g, i) => push(c.supporting, ev(g.finding!, i === 0 ? 1.5 : 0.5, `${g.service} reports ${g.tags.includes("connection_refused") ? "connection refused to" : "cache misses on"} ${svc} and falls back to the database.`)));
    push(c.supporting, ev(byKind(svc, "error_origin")[0], 1, "Failing spans in traces bottom out in cache calls."));
    push(c.supporting, ev(byKind(svc, "root_candidate")[0], 1, "Unhealthy while having no unhealthy dependencies."));
    if (isEarliest(svc)) push(c.supporting, ev(firstUnhealthyFinding(svc), 1, "Earliest unhealthy signal in the incident window."));
    const cacheOnset = unhealthyOnset(svc);
    for (const db of state.anomalousServices) {
      if (svcKind(db) !== "database") continue;
      const load = anomaly(db, "request_rate");
      if (load && load.direction === "up" && load.ratio >= 1.8 && cacheOnset !== null && load.onset >= cacheOnset) {
        push(c.supporting, ev(load.finding, 1.5, `${db} query volume rose ${fmtNum(load.ratio)}× ${minutes(load.onset - cacheOnset)} after the cache degraded — consistent with cache-miss fallback.`));
        c.title = `Cache failure on ${svc} shifting load onto ${db}`;
      }
    }
    const earlier = earlierElsewhere(svc);
    if (earlier) push(c.contradictory, ev(earlier, 1.5, `${earlier.service} changed earlier than the cache.`));
    candidates.push(c);
  }

  // --- Deployment regression -----------------------------------------------
  for (const f of findings.filter((x) => x.kind === "deploy_before_onset")) {
    const svc = f.service;
    const version = String(f.data?.version ?? "");
    const isConfig = f.data?.changeType === "config";
    const c: Candidate = {
      category: "deployment_regression",
      service: svc,
      title: isConfig ? `Config change on ${svc} caused the regression` : `Regression introduced by ${svc} ${version}`,
      supporting: [],
      contradictory: [],
      extraRelated: [f.refs.deploymentId!],
    };
    push(c.supporting, ev(f, 3 * f.strength, `${isConfig ? "Config change" : "Deployment"} landed ${minutes((f.data?.deltaMinutes as number) * 60_000)} before the first anomaly.`));
    push(c.supporting, ev(findings.find((x) => x.kind === "version_correlated_errors" && x.refs.deploymentId === f.refs.deploymentId), 2.5, `New errors are emitted exclusively by ${version}.`));
    const newErr = logFindings(svc).find((g) => g.level === "error" && g.baselineCount === 0 && (g.firstSeen ?? 0) >= (f.ts ?? 0));
    if (newErr) push(c.supporting, ev(newErr.finding!, 1.5, `New error signature on ${svc} appeared after the change.`));
    push(c.supporting, ev(byKind(svc, "error_origin")[0], 2, `Failing traces originate in ${svc} spans.`));
    push(c.supporting, ev(byKind(svc, "root_candidate")[0], 1, `${svc} is unhealthy while its dependencies are healthy.`));
    if (isEarliest(svc)) push(c.supporting, ev(firstUnhealthyFinding(svc), 0.8, `${svc} shows the earliest unhealthy signal.`));
    push(c.contradictory, ev(findings.find((x) => x.kind === "post_deploy_healthy" && x.refs.deploymentId === f.refs.deploymentId), 3, `${svc} stayed healthy after the change.`));
    push(c.contradictory, ev(byKind(svc, "propagation")[0], 1.5, `${svc}'s symptoms are explained by unhealthy downstream dependencies.`));
    const downstream = new Set(input.dependencies.filter((d) => d.source === svc).map((d) => d.target));
    const deeperOrigin = findings.find((x) => x.kind === "error_origin" && x.service !== svc && downstream.has(x.service));
    push(c.contradictory, ev(deeperOrigin, 1.5, `Errors originate downstream in ${deeperOrigin?.service}, not in ${svc}.`));
    candidates.push(c);
  }

  // --- In-service fault (no deployment) -------------------------------------
  for (const svc of state.anomalousServices) {
    const kind = svcKind(svc);
    if (kind === "database" || kind === "cache") continue;
    const origin = byKind(svc, "error_origin")[0];
    const root = byKind(svc, "root_candidate")[0];
    if (!origin && !root) continue;
    const c: Candidate = { category: "dependency_failure", service: svc, title: `Fault inside ${svc}`, supporting: [], contradictory: [], extraRelated: [] };
    push(c.supporting, ev(origin, 2, `Failing traces originate in ${svc}.`));
    const exc = logFindings(svc).find((g) => g.level === "error" && g.baselineCount === 0);
    if (exc) push(c.supporting, ev(exc.finding!, 1.5, `New error signature: "${exc.sample.slice(0, 70)}".`));
    push(c.supporting, ev(root, 1, `${svc} is unhealthy while its dependencies are healthy.`));
    const er = anomaly(svc, "error_rate");
    if (er?.unhealthy) push(c.supporting, ev(er.finding, 1, `Error rate rose to ${fmtNum(er.peak)}%.`));
    if (isEarliest(svc)) push(c.supporting, ev(firstUnhealthyFinding(svc), 0.8, "Earliest unhealthy signal."));
    const recentDeploy = findings.find((x) => x.kind === "deploy_before_onset" && x.service === svc && x.strength >= 0.6);
    push(c.contradictory, ev(recentDeploy, 1.5, "A deployment shortly before onset is a more specific explanation for the same symptoms."));
    push(c.contradictory, ev(byKind(svc, "propagation")[0], 1.5, "Its symptoms are explained by unhealthy downstream dependencies."));
    candidates.push(c);
  }

  // --- Traffic surge ---------------------------------------------------------
  const ruledOut: RuledOut[] = [];
  const gateways = input.services.filter((s) => s.kind === "gateway").map((s) => s.id);
  for (const gw of gateways) {
    const rps = anomaly(gw, "request_rate");
    if (rps && rps.direction === "up" && rps.ratio >= 1.5) {
      candidates.push({ category: "traffic_surge", service: gw, title: "Ingress traffic surge overloading the platform", supporting: [ev(rps.finding, 2.5, `Ingress request rate rose ${fmtNum(rps.ratio)}×.`)!], contradictory: [], extraRelated: [] });
    } else {
      ruledOut.push({ title: "Ingress traffic surge", reason: `${gw} request rate stayed within its baseline band, so excess load from users does not explain the incident.`, findingIds: [] });
    }
  }

  // --- Score, filter and rank ---------------------------------------------
  const scored = candidates.map((c) => {
    const support = c.supporting.reduce((a, r) => a + r.weight, 0);
    const contra = c.contradictory.reduce((a, r) => a + r.weight, 0);
    return { c, score: round(support - contra) };
  });
  for (const { c, score } of scored) {
    if (score <= 1 || c.supporting.length === 0) {
      ruledOut.push({
        title: c.title,
        reason: c.contradictory.length ? c.contradictory.map((r) => r.reason).join(" ") : "Insufficient supporting evidence.",
        findingIds: [...c.contradictory, ...c.supporting].map((r) => r.findingId),
      });
    }
  }
  const kept = scored.filter((s) => s.score > 1 && s.c.supporting.length > 0).sort((a, b) => b.score - a.score).slice(0, 5);
  const maxScore = kept[0]?.score ?? 1;
  const findingById = new Map(findings.map((f) => [f.id, f]));
  const hypotheses: Hypothesis[] = kept.map(({ c, score }, i) => {
    const confidence = round(clamp((score / (score + 4)) * (0.55 + 0.45 * (score / maxScore)), 0.05, 0.95));
    const impacted = [...dependentsOf(c.service, input.dependencies)].filter((s) => state.anomalousServices.has(s));
    const related = new Set<string>(c.extraRelated);
    for (const r of c.supporting) for (const id of findingById.get(r.findingId)?.refs.logIds?.slice(0, 2) ?? []) related.add(id);
    const topReasons = [...c.supporting].sort((a, b) => b.weight - a.weight).slice(0, 3).map((r) => r.reason);
    const explanation = `${c.title}. ${topReasons.join(" ")}${impacted.length ? ` The failure propagates to ${impacted.join(", ")}, which depend on ${c.service}.` : ""}${
      c.contradictory.length ? ` Caveat: ${c.contradictory.map((r) => r.reason).join(" ")}` : ""
    }`;
    return {
      id: `H${i + 1}`,
      rank: i + 1,
      category: c.category,
      service: c.service,
      title: c.title,
      explanation,
      confidence,
      confidenceLabel: confidence >= 0.65 ? "high" : confidence >= 0.35 ? "medium" : "low",
      ruleScore: score,
      aiAdjustment: null,
      aiRationale: null,
      supportingEvidence: [...c.supporting].sort((a, b) => b.weight - a.weight),
      contradictoryEvidence: c.contradictory,
      relatedEventIds: [...related].filter(Boolean).slice(0, 8),
      affectedServices: [c.service, ...impacted],
      nextSteps: nextSteps(c, findingById),
    };
  });
  return { hypotheses, ruledOut };
}

function nextSteps(c: Candidate, findingById: Map<string, Finding>): string[] {
  const s = c.service;
  switch (c.category) {
    case "database_saturation":
      return [
        `Inspect active sessions and wait events on ${s} (pg_stat_activity) to confirm which statements hold connections.`,
        `Run EXPLAIN (ANALYZE, BUFFERS) on the slow statement and check for sequential scans / missing indexes.`,
        `Check whether callers' connection-pool limits sum above max_connections.`,
      ];
    case "cache_failure":
      return [
        `Check ${s} INFO memory / INFO stats for maxmemory, evictions and restart time.`,
        `Confirm the database load increase lines up with cache-miss fallbacks in callers.`,
        `Review the maxmemory-policy (noeviction turns memory pressure into write errors and OOM).`,
      ];
    case "deployment_regression": {
      const dep = c.supporting.map((r) => findingById.get(r.findingId)).find((f) => f?.refs.deploymentId);
      const v = dep?.data?.version ?? "the new version";
      const prev = dep?.data?.previousVersion ?? "the previous version";
      return [
        `Diff ${prev}..${v} for ${s}, focusing on code paths in the new error stack traces.`,
        `Compare error rates per version (canary vs stable) to confirm the regression is version-specific.`,
        `Prepare a rollback of ${s} to ${prev} (requires human approval).`,
      ];
    }
    case "dependency_failure":
      return [`Review the new error signatures and recent changes in ${s}.`, `Check ${s} pod health, restarts and resource limits.`, `Verify ${s}'s external dependencies (third-party APIs) are reachable.`];
    case "traffic_surge":
      return ["Break down ingress traffic by client / route to identify the source.", "Consider rate limiting or autoscaling the gateway tier."];
  }
}
