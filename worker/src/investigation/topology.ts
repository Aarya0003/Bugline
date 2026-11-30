import type { WorkingState } from "./context";
import { nextFindingId } from "./context";
import { round } from "./stats";

/** Transitive upstream callers — who would be impacted if `service` fails. */
export function dependentsOf(service: string, deps: { source: string; target: string }[]): Set<string> {
  const out = new Set<string>();
  const stack = [service];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const d of deps) {
      if (d.target === cur && !out.has(d.source)) {
        out.add(d.source);
        stack.push(d.source);
      }
    }
  }
  return out;
}

export function runTopologyInvestigator(state: WorkingState) {
  const { dependencies } = state.input;
  const anomalous = new Set<string>();
  for (const a of state.anomalies) if (a.unhealthy) anomalous.add(a.service);
  for (const g of state.logGroups) if (g.finding && g.level === "error") anomalous.add(g.service);
  state.anomalousServices = anomalous;

  for (const svc of anomalous) {
    const downstream = dependencies.filter((d) => d.source === svc).map((d) => d.target);
    const badDeps = downstream.filter((t) => anomalous.has(t));
    state.explainedBy[svc] = badDeps;
    if (badDeps.length === 0) {
      state.rootCandidates.add(svc);
      const impacted = [...dependentsOf(svc, dependencies)].filter((s) => anomalous.has(s));
      const blast = impacted.length / Math.max(1, anomalous.size - 1);
      state.findings.push({
        id: nextFindingId(state, "TOP"),
        source: "topology",
        service: svc,
        kind: "root_candidate",
        title: `${svc} is unhealthy while all of its dependencies are healthy`,
        detail: `${downstream.length ? `Its dependencies (${downstream.join(", ")}) show no anomalies` : `${svc} has no downstream dependencies`}, so the degradation cannot be explained by propagation. ${impacted.length} unhealthy service(s) depend on it${impacted.length ? `: ${impacted.join(", ")}` : ""}.`,
        ts: null,
        strength: round(0.5 + 0.5 * blast),
        refs: {},
        data: { impacted, blastRadius: round(blast) },
      });
    } else {
      state.findings.push({
        id: nextFindingId(state, "TOP"),
        source: "topology",
        service: svc,
        kind: "propagation",
        title: `${svc} depends on unhealthy ${badDeps.join(", ")}`,
        detail: `The symptoms on ${svc} may be propagated from its downstream dependencies (${badDeps.join(", ")}).`,
        ts: null,
        strength: 0.5,
        refs: {},
        data: { dependencies: badDeps },
      });
    }
  }
  return {
    recordsExamined: dependencies.length,
    sources: ["service-graph"],
    summary: anomalous.size
      ? `${anomalous.size} unhealthy services; root candidates (no unhealthy dependencies): ${[...state.rootCandidates].join(", ") || "none"}.`
      : "No unhealthy services found in the dependency graph.",
  };
}
