import type { CorrelatedEvent } from "../../../shared/types";
import type { WorkingState } from "./context";
import { minutes } from "./stats";

/** Builds one chronological view across all sources and records causal-order links between dependent services. */
export function runCorrelator(state: WorkingState) {
  const events: CorrelatedEvent[] = [];
  for (const f of state.findings) {
    if (f.ts === null) continue;
    events.push({ id: `E-${events.length + 1}`, ts: f.ts, service: f.service, source: f.source, label: f.title, findingId: f.id });
  }
  for (const s of state.input.incident.detection) {
    events.push({ id: `E-${events.length + 1}`, ts: s.firedAt, service: s.service, source: "metrics", label: `Alert fired: ${s.rule} on ${s.service}` });
  }
  // Causal order: for each propagation edge compare the first unhealthy onset of caller vs dependency.
  const firstOnset: Record<string, number> = {};
  for (const a of state.anomalies) if (a.unhealthy) firstOnset[a.service] = Math.min(firstOnset[a.service] ?? Infinity, a.onset);
  let links = 0;
  for (const [svc, deps] of Object.entries(state.explainedBy)) {
    for (const dep of deps) {
      if (firstOnset[svc] === undefined || firstOnset[dep] === undefined) continue;
      const lag = firstOnset[svc] - firstOnset[dep];
      if (lag >= 0) {
        links++;
        events.push({ id: `E-${events.length + 1}`, ts: firstOnset[svc], service: svc, source: "topology", label: `${svc} degraded ${minutes(lag)} after its dependency ${dep}` });
      }
    }
  }
  events.sort((a, b) => a.ts - b.ts);
  return {
    events: events.slice(0, 40),
    firstOnset,
    recordsExamined: state.findings.length,
    summary: `${events.length} time-stamped events aligned; ${links} dependency link(s) consistent with downstream → upstream propagation.${state.onset ? "" : " No clear onset."}`,
  };
}
