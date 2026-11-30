import { CAPACITY } from "../catalog";
import type { MetricAnomaly, WorkingState } from "./context";
import { nextFindingId } from "./context";
import { clamp, fmtNum, mean, round, stddev } from "./stats";

/** Minimum absolute noise floor and minimum relative change per metric before something counts as anomalous. */
const FLOOR: Record<string, { abs: number; rel: number }> = {
  error_rate: { abs: 0.5, rel: 1.5 },
  latency_p95: { abs: 2, rel: 0.3 },
  request_rate: { abs: 5, rel: 0.25 },
  cpu: { abs: 2, rel: 0.3 },
  active_connections: { abs: 2, rel: 0.3 },
  hit_ratio: { abs: 1, rel: 0.15 },
  memory_used: { abs: 1, rel: 0.12 },
};

/** Which direction of change is harmful for each metric (request_rate is informational: either way). */
const HARMFUL: Record<string, "up" | "down" | "either"> = {
  error_rate: "up",
  latency_p95: "up",
  cpu: "up",
  active_connections: "up",
  memory_used: "up",
  hit_ratio: "down",
  request_rate: "either",
};

export function runMetricsInvestigator(state: WorkingState) {
  const { window } = state;
  let examined = 0;
  for (const s of state.input.series) {
    const floor = FLOOR[s.metric] ?? { abs: 1, rel: 0.3 };
    const base: number[] = [];
    const scan: { ts: number; v: number }[] = [];
    s.points.forEach((v, i) => {
      const ts = s.startTs + i * s.stepMs;
      if (ts < window.from || ts > window.to) return;
      examined++;
      if (ts < window.baselineEnd) base.push(v);
      else scan.push({ ts, v });
    });
    if (base.length < 5 || scan.length < 2) continue;
    const mu = mean(base);
    const sigma = Math.max(stddev(base), Math.abs(mu) * 0.05, floor.abs / 4);
    const isOut = (v: number) => {
      const dev = v - mu;
      const rel = s.metric === "error_rate" ? Math.abs(dev) : Math.abs(dev) / Math.max(Math.abs(mu), 1e-6);
      const relNeeded = s.metric === "error_rate" ? floor.rel : floor.rel;
      return Math.abs(dev) > 4 * sigma && Math.abs(dev) >= floor.abs && rel >= relNeeded;
    };
    let onsetIdx = -1;
    for (let i = 0; i + 1 < scan.length; i++) {
      if (isOut(scan[i].v) && isOut(scan[i + 1].v) && Math.sign(scan[i].v - mu) === Math.sign(scan[i + 1].v - mu)) {
        onsetIdx = i;
        break;
      }
    }
    if (onsetIdx < 0) continue;
    const direction = scan[onsetIdx].v > mu ? "up" : "down";
    const after = scan.slice(onsetIdx).map((p) => p.v);
    const peak = direction === "up" ? Math.max(...after) : Math.min(...after);
    const ratio = direction === "up" ? peak / Math.max(mu, 1e-6) : Math.max(mu, 1e-6) / Math.max(peak, 1e-6);
    const harmful = HARMFUL[s.metric] ?? "up";
    const unhealthy = harmful === "either" ? false : harmful === direction;
    const strength =
      s.metric === "error_rate" ? clamp((peak - mu) / 20, 0.25, 1) : clamp(Math.log2(Math.max(ratio, 1.01)) / 4, 0.2, 1);
    const capacity = CAPACITY[s.service]?.[s.metric];
    const saturated = capacity !== undefined && direction === "up" && peak >= capacity * 0.95;
    const arrow = direction === "up" ? "rose" : "fell";
    const unit = s.unit === "%" ? "%" : ` ${s.unit}`;
    const ratioText = s.metric === "error_rate" ? `+${fmtNum(peak - mu)} pp` : `${fmtNum(ratio)}×`;
    const id = nextFindingId(state, "MET");
    const finding = {
      id,
      source: "metrics" as const,
      service: s.service,
      kind: saturated ? "saturation" : "metric_anomaly",
      title: `${s.service} ${s.metric} ${arrow} ${fmtNum(mu)} → ${fmtNum(peak)}${unit} (${ratioText})`,
      detail: `Baseline mean ${fmtNum(mu)}${unit} (σ=${fmtNum(sigma)}) over ${base.length} samples; sustained breach of 4σ starting at the onset sample.${saturated ? ` Peak reached ${Math.round((peak / capacity!) * 100)}% of capacity (${capacity}).` : ""}`,
      ts: scan[onsetIdx].ts,
      strength: round(saturated ? Math.max(strength, 0.9) : strength),
      refs: { metric: `${s.service}:${s.metric}` },
      data: { metric: s.metric, baseline: round(mu), peak: round(peak), ratio: round(ratio), direction, unhealthy, saturated, unit: s.unit },
    };
    state.findings.push(finding);
    const anomaly: MetricAnomaly = { service: s.service, metric: s.metric, unit: s.unit, baseline: mu, peak, onset: scan[onsetIdx].ts, direction, ratio, unhealthy, finding };
    state.anomalies.push(anomaly);
  }
  state.anomalies.sort((a, b) => a.onset - b.onset);
  const unhealthy = state.anomalies.filter((a) => a.unhealthy);
  state.onset = unhealthy.length ? unhealthy[0].onset : null;
  return {
    recordsExamined: examined,
    sources: [...new Set(state.input.series.map((s) => `metrics:${s.service}`))],
    summary: state.anomalies.length
      ? `${state.anomalies.length} anomalous series across ${new Set(state.anomalies.map((a) => a.service)).size} services; earliest unhealthy change: ${unhealthy[0]?.service ?? "n/a"} ${unhealthy[0]?.metric ?? ""}.`
      : "No metric deviated from its baseline beyond 4σ.",
  };
}
