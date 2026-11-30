import type { Span } from "../../../shared/types";
import type { TraceStats, WorkingState } from "./context";
import { nextFindingId } from "./context";
import { clamp, fmtNum, mean, round } from "./stats";

export function runTraceInvestigator(state: WorkingState) {
  const { window, input } = state;
  const byTrace = new Map<string, Span[]>();
  for (const s of input.spans) {
    if (s.startTs < window.from || s.startTs > window.to) continue;
    const list = byTrace.get(s.traceId) ?? [];
    list.push(s);
    byTrace.set(s.traceId, list);
  }
  const stats: TraceStats = { incidentTraces: 0, erroringTraces: 0, baselineTraces: 0, originByService: {}, selfTime: {} };
  const originSamples: Record<string, { traceIds: string[]; spanIds: string[]; messages: Record<string, number>; firstTs: number }> = {};
  let firstIncidentTrace: number | null = null;
  const selfSamples: Record<string, { baseline: number[]; incident: number[] }> = {};
  const incidentStart = input.incident.startedAt - 60_000;
  let spansExamined = 0;

  for (const [traceId, spans] of byTrace) {
    spansExamined += spans.length;
    const root = spans.find((s) => !s.parentId);
    if (!root) continue;
    const phase = root.startTs < window.baselineEnd ? "baseline" : root.startTs >= incidentStart ? "incident" : null;
    if (!phase) continue;
    if (phase === "baseline") stats.baselineTraces++;
    else {
      stats.incidentTraces++;
      firstIncidentTrace = firstIncidentTrace === null ? root.startTs : Math.min(firstIncidentTrace, root.startTs);
    }
    const children = new Map<string, Span[]>();
    for (const s of spans) if (s.parentId) children.set(s.parentId, [...(children.get(s.parentId) ?? []), s]);
    // Self time per service for this trace.
    const perService: Record<string, number> = {};
    for (const s of spans) {
      const childTotal = (children.get(s.spanId) ?? []).reduce((a, c) => a + c.durationMs, 0);
      perService[s.service] = (perService[s.service] ?? 0) + Math.max(0, s.durationMs - childTotal);
    }
    for (const [svc, ms] of Object.entries(perService)) {
      selfSamples[svc] ??= { baseline: [], incident: [] };
      selfSamples[svc][phase].push(ms);
    }
    if (phase === "incident" && spans.some((s) => s.status === "error")) {
      stats.erroringTraces++;
      // Error origin: an erroring span none of whose children errored.
      const origins = spans.filter((s) => s.status === "error" && !(children.get(s.spanId) ?? []).some((c) => c.status === "error"));
      const countedHere = new Set<string>();
      for (const o of origins) {
        if (!countedHere.has(o.service)) stats.originByService[o.service] = (stats.originByService[o.service] ?? 0) + 1;
        countedHere.add(o.service);
        const bucket = (originSamples[o.service] ??= { traceIds: [], spanIds: [], messages: {}, firstTs: o.startTs });
        bucket.firstTs = Math.min(bucket.firstTs, o.startTs);
        if (bucket.traceIds.length < 5 && !bucket.traceIds.includes(traceId)) bucket.traceIds.push(traceId);
        if (bucket.spanIds.length < 5) bucket.spanIds.push(o.spanId);
        const msg = String(o.attrs?.["error.message"] ?? `${o.operation} failed`);
        bucket.messages[msg] = (bucket.messages[msg] ?? 0) + 1;
      }
    }
  }

  for (const [svc, n] of Object.entries(stats.originByService)) {
    const share = n / Math.max(1, stats.erroringTraces);
    if (share < 0.2) continue;
    const s = originSamples[svc];
    const topMsg = Object.entries(s.messages).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    state.findings.push({
      id: nextFindingId(state, "TRC"),
      source: "traces",
      service: svc,
      kind: "error_origin",
      title: `Errors originate in ${svc} spans (${n} of ${stats.erroringTraces} failing traces)`,
      detail: `In failing traces the deepest erroring span (no erroring children) belongs to ${svc}. Most common error: "${topMsg}". Upstream errors are propagation.`,
      ts: s.firstTs,
      strength: round(clamp(share, 0.3, 1)),
      refs: { traceIds: s.traceIds, spanIds: s.spanIds },
      data: { share: round(share), count: n, topMessage: topMsg },
    });
  }

  for (const [svc, v] of Object.entries(selfSamples)) {
    const b = mean(v.baseline);
    const i = mean(v.incident);
    stats.selfTime[svc] = { baseline: round(b, 1), incident: round(i, 1) };
  }
  // Latency hotspot: the service whose own (self) time grew the most, in absolute ms.
  const candidates = Object.entries(stats.selfTime)
    .map(([svc, t]) => ({ svc, ...t, delta: t.incident - t.baseline, ratio: t.incident / Math.max(t.baseline, 0.1) }))
    .filter((c) => c.delta >= 50 && c.ratio >= 3)
    .sort((a, b) => b.delta - a.delta);
  const totalDelta = candidates.reduce((a, c) => a + c.delta, 0);
  for (const c of candidates.slice(0, 2)) {
    const share = c.delta / Math.max(totalDelta, 1);
    if (share < 0.25) continue;
    state.findings.push({
      id: nextFindingId(state, "TRC"),
      source: "traces",
      service: c.svc,
      kind: "latency_hotspot",
      title: `${c.svc} self-time per trace grew ${fmtNum(c.baseline)} → ${fmtNum(c.incident)} ms (${fmtNum(c.ratio)}×)`,
      detail: `${Math.round(share * 100)}% of the added end-to-end latency is spent inside ${c.svc} itself (excluding its children), comparing ${stats.baselineTraces} baseline traces with ${stats.incidentTraces} incident traces.`,
      ts: firstIncidentTrace,
      strength: round(clamp(share, 0.3, 1)),
      refs: {},
      data: { baselineMs: c.baseline, incidentMs: c.incident, share: round(share) },
    });
  }
  state.traceStats = stats;
  return {
    recordsExamined: spansExamined,
    sources: [`traces:${byTrace.size} traces`],
    summary: `${byTrace.size} traces (${stats.baselineTraces} baseline, ${stats.incidentTraces} during incident, ${stats.erroringTraces} failing). ${
      Object.keys(stats.originByService).length ? `Error origins: ${Object.entries(stats.originByService).map(([s, n]) => `${s}×${n}`).join(", ")}.` : "No erroring spans."
    }`,
  };
}
