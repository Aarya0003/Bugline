import type { Finding, Hypothesis, RemediationProposal } from "../../../shared/types";

/**
 * Maps hypotheses to SAFE, human-approved remediation proposals.
 * `commandPreview` is shown to the operator for review; TraceMind never executes it.
 */
export function proposeRemediations(hypotheses: Hypothesis[], findings: Finding[]): RemediationProposal[] {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const out: RemediationProposal[] = [];
  for (const h of hypotheses.filter((x) => x.confidence >= 0.3).slice(0, 2)) {
    const s = h.service;
    const cited = h.supportingEvidence.map((r) => byId.get(r.findingId)).filter(Boolean) as Finding[];
    switch (h.category) {
      case "deployment_regression": {
        const dep = cited.find((f) => f.kind === "deploy_before_onset");
        const prev = String(dep?.data?.previousVersion ?? "previous");
        const ver = String(dep?.data?.version ?? "current");
        out.push({ kind: "rollback", title: `Roll back ${s} to ${prev}`, description: `Revert ${s} from ${ver} to the last known-good version ${prev}. Expected to stop the new error signature immediately.`, risk: "medium", hypothesisId: h.id, service: s, commandPreview: `kubectl rollout undo deployment/${s}   # ${ver} -> ${prev}` });
        out.push({ kind: "review_service", title: `Review the ${ver} change set`, description: `Inspect the commits between ${prev} and ${ver} before re-deploying a fix.`, risk: "low", hypothesisId: h.id, service: s, commandPreview: `git log --oneline ${prev}..${ver} && git diff ${prev}..${ver} --stat` });
        break;
      }
      case "database_saturation": {
        const slow = cited.find((f) => (f.data?.tags as string[] | undefined)?.includes("slow_query"));
        const m = slow ? /FROM (\w+) (\w+ )?WHERE (?:\w+\.)?(\w+) =/i.exec(String(slow.data?.sample ?? slow.title)) : null;
        out.push({ kind: "inspect_db", title: `Inspect connection saturation on ${s}`, description: "List non-idle sessions, their wait events and query age to confirm which statements hold the pool.", risk: "low", hypothesisId: h.id, service: s, commandPreview: "SELECT pid, state, wait_event_type, now() - query_start AS age, left(query, 80) FROM pg_stat_activity WHERE state <> 'idle' ORDER BY age DESC;" });
        out.push({ kind: "kill_query", title: "Terminate long-running statements (> 30 s)", description: "Frees connection slots quickly. Affected client requests will fail and retry.", risk: "high", hypothesisId: h.id, service: s, commandPreview: "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'active' AND now() - query_start > interval '30 seconds';" });
        if (m) out.push({ kind: "review_service", title: `Add an index for the slow query on ${m[1]}.${m[3]}`, description: "Eliminates the sequential scan that drives latency. Build concurrently to avoid locking writes.", risk: "medium", hypothesisId: h.id, service: s, commandPreview: `CREATE INDEX CONCURRENTLY idx_${m[1]}_${m[3]} ON ${m[1]} (${m[3]});` });
        break;
      }
      case "cache_failure":
        out.push({ kind: "inspect_cache", title: `Inspect ${s} memory and restart history`, description: "Confirm maxmemory, evicted keys and uptime.", risk: "low", hypothesisId: h.id, service: s, commandPreview: `redis-cli -h ${s} INFO memory && redis-cli -h ${s} INFO server | grep uptime` });
        out.push({ kind: "restart", title: `Switch ${s} to allkeys-lru eviction`, description: "Prevents OOM kills by evicting cold keys instead of rejecting writes.", risk: "medium", hypothesisId: h.id, service: s, commandPreview: `redis-cli -h ${s} CONFIG SET maxmemory-policy allkeys-lru` });
        out.push({ kind: "scale", title: "Protect the database while the cache warms up", description: "Temporarily rate-limit cache-miss fallbacks or add read capacity.", risk: "medium", hypothesisId: h.id, service: s, commandPreview: "# e.g. enable request coalescing / read replica for session lookups" });
        break;
      case "dependency_failure":
        out.push({ kind: "review_service", title: `Review recent errors in ${s}`, description: "Open the new error signatures and failing traces for this service.", risk: "low", hypothesisId: h.id, service: s, commandPreview: `# filter logs: service=${s} level=error` });
        break;
      case "traffic_surge":
        out.push({ kind: "scale", title: "Scale out the gateway tier", description: "Add capacity while the traffic source is identified.", risk: "medium", hypothesisId: h.id, service: s, commandPreview: `kubectl scale deployment/${s} --replicas=<n>` });
        break;
    }
  }
  return out;
}
