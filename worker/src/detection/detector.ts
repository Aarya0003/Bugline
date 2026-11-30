import type { DetectionSignal, MetricSeries, Severity } from "../../../shared/types";
import { CAPACITY, SERVICES } from "../catalog";
import { mean } from "../investigation/stats";

/**
 * Threshold monitors evaluated over metric series (the "simulated monitoring signals").
 * A rule fires when its condition holds for `sustain` consecutive samples.
 */
interface Rule {
  id: string;
  label: string;
  metric: string;
  sustain: number;
  threshold: (baseline: number, service: string) => number;
  breached: (value: number, threshold: number) => boolean;
  severity: (peak: number, baseline: number, threshold: number) => Severity;
}

const RULES: Rule[] = [
  {
    id: "high_error_rate",
    label: "Elevated error rate",
    metric: "error_rate",
    sustain: 2,
    threshold: (b) => Math.max(2, b * 5),
    breached: (v, t) => v > t,
    severity: (peak) => (peak >= 20 ? "critical" : peak >= 8 ? "high" : peak >= 4 ? "medium" : "low"),
  },
  {
    id: "high_latency",
    label: "High p95 latency",
    metric: "latency_p95",
    sustain: 2,
    threshold: (b) => b * 3,
    breached: (v, t) => v > t,
    severity: (peak, b) => (peak / Math.max(b, 0.001) >= 20 ? "high" : "medium"),
  },
  {
    id: "cache_hit_drop",
    label: "Cache hit ratio collapse",
    metric: "hit_ratio",
    sustain: 2,
    threshold: () => 60,
    breached: (v, t) => v < t,
    severity: () => "high",
  },
  {
    id: "connection_saturation",
    label: "Connection pool saturation",
    metric: "active_connections",
    sustain: 2,
    threshold: (_b, service) => (CAPACITY[service]?.active_connections ?? 100) * 0.9,
    breached: (v, t) => v >= t,
    severity: () => "high",
  },
];

const SEVERITY_ORDER: Severity[] = ["low", "medium", "high", "critical"];

export function evaluateMonitors(series: MetricSeries[]): DetectionSignal[] {
  const signals: DetectionSignal[] = [];
  for (const rule of RULES) {
    for (const s of series.filter((x) => x.metric === rule.metric)) {
      const baselinePts = s.points.slice(0, Math.floor(s.points.length / 2));
      const baseline = mean(baselinePts);
      const threshold = rule.threshold(baseline, s.service);
      let run = 0;
      for (let i = 0; i < s.points.length; i++) {
        if (rule.breached(s.points[i], threshold)) run++;
        else run = 0;
        if (run >= rule.sustain) {
          const after = s.points.slice(i - rule.sustain + 1);
          const peak = rule.metric === "hit_ratio" ? Math.min(...after) : Math.max(...after);
          signals.push({
            rule: rule.id,
            service: s.service,
            metric: s.metric,
            observed: Math.round(peak * 100) / 100,
            threshold: Math.round(threshold * 100) / 100,
            baseline: Math.round(baseline * 100) / 100,
            unit: s.unit,
            firedAt: s.startTs + i * s.stepMs,
            severity: rule.severity(peak, baseline, threshold),
          });
          break;
        }
      }
    }
  }
  return signals.sort((a, b) => a.firedAt - b.firedAt);
}

export interface DetectedIncident {
  title: string;
  description: string;
  severity: Severity;
  affectedServices: string[];
  startedAt: number;
  detectedAt: number;
  signals: DetectionSignal[];
}

const RULE_LABEL = Object.fromEntries(RULES.map((r) => [r.id, r.label]));

/**
 * Severity reflects customer impact, measured at the user-facing edge (gateway), not the loudest internal alert.
 * SEV1: >=10% edge errors · SEV2: >=4% edge errors or >=10x edge latency · SEV3: any edge symptom · SEV4: internal-only.
 */
export function impactSeverity(signals: DetectionSignal[]): Severity {
  const edge = signals.filter((s) => SERVICES.find((x) => x.id === s.service)?.kind === "gateway");
  const err = edge.find((s) => s.metric === "error_rate")?.observed ?? 0;
  const lat = edge.find((s) => s.metric === "latency_p95");
  const latRatio = lat ? lat.observed / Math.max(lat.baseline, 0.001) : 0;
  if (err >= 10) return "critical";
  if (err >= 4 || latRatio >= 10) return "high";
  if (edge.length) return "medium";
  return "low";
}

/** Groups fired signals into one incident. The title describes the user-facing symptom, not the cause. */
export function buildIncidentFromSignals(signals: DetectionSignal[], stepMs = 60_000): DetectedIncident | null {
  if (!signals.length) return null;
  const severity = impactSeverity(signals);
  const tierOf = (svc: string) => SERVICES.find((s) => s.id === svc)?.kind === "gateway" ? 0 : 1;
  // Primary symptom: the most user-facing service (gateway first), then highest severity, then earliest.
  const primary = [...signals].sort(
    (a, b) => tierOf(a.service) - tierOf(b.service) || SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity) || a.firedAt - b.firedAt,
  )[0];
  const affectedServices = [...new Set(signals.map((s) => s.service))];
  const fmt = (s: DetectionSignal) => `${RULE_LABEL[s.rule] ?? s.rule} on ${s.service}: ${s.observed}${s.unit === "%" ? "%" : ` ${s.unit}`} (threshold ${s.threshold}${s.unit === "%" ? "%" : ` ${s.unit}`}, baseline ${s.baseline})`;
  const others = signals.length - 1;
  const title = `${RULE_LABEL[primary.rule]} on ${primary.service}${others > 0 ? ` (+${others} related alert${others > 1 ? "s" : ""})` : ""}`;
  const description = `Detected automatically by TraceMind monitors. ${signals.length} alert rule(s) fired across ${affectedServices.length} service(s):\n${signals.map((s) => `• ${fmt(s)}`).join("\n")}`;
  const detectedAt = Math.min(...signals.map((s) => s.firedAt));
  return {
    title,
    description,
    severity,
    affectedServices,
    // First breaching sample = fire time minus the sustain window.
    startedAt: detectedAt - stepMs,
    detectedAt,
    signals,
  };
}
