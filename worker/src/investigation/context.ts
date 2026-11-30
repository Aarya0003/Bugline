import type { Deployment, Finding, Incident, LogEntry, MetricSeries, Service, ServiceDependency, Span } from "../../../shared/types";

/** Everything the engine is allowed to look at. Ground truth is deliberately NOT part of this. */
export interface InvestigationInput {
  incident: Incident;
  services: Service[];
  dependencies: ServiceDependency[];
  logs: LogEntry[];
  series: MetricSeries[];
  spans: Span[];
  deployments: Deployment[];
}

export interface InvestigationWindow {
  from: number;
  to: number;
  /** Samples before this timestamp are treated as the healthy baseline. */
  baselineEnd: number;
}

export function computeWindow(incident: Incident): InvestigationWindow {
  const from = incident.startedAt - 40 * 60_000;
  const to = incident.detectedAt + 20 * 60_000;
  return { from, to, baselineEnd: incident.startedAt - 8 * 60_000 };
}

export type Direction = "up" | "down";

export interface MetricAnomaly {
  service: string;
  metric: string;
  unit: string;
  baseline: number;
  peak: number;
  onset: number;
  direction: Direction;
  ratio: number;
  /** true when the direction is harmful (errors/latency up, hit ratio down, ...). */
  unhealthy: boolean;
  finding: Finding;
}

export interface LogGroup {
  service: string;
  level: string;
  signature: string;
  sample: string;
  baselineCount: number;
  incidentCount: number;
  firstSeen: number | null;
  versions: Record<string, number>;
  peers: string[];
  tags: string[];
  logIds: string[];
  finding: Finding | null;
}

export interface TraceStats {
  incidentTraces: number;
  erroringTraces: number;
  baselineTraces: number;
  originByService: Record<string, number>;
  selfTime: Record<string, { baseline: number; incident: number }>;
}

/** Shared state as the steps run. Each investigator appends findings. */
export interface WorkingState {
  input: InvestigationInput;
  window: InvestigationWindow;
  findings: Finding[];
  anomalies: MetricAnomaly[];
  logGroups: LogGroup[];
  traceStats: TraceStats | null;
  onset: number | null;
  anomalousServices: Set<string>;
  rootCandidates: Set<string>;
  explainedBy: Record<string, string[]>;
  counters: Record<string, number>;
}

export function nextFindingId(state: WorkingState, prefix: string): string {
  state.counters[prefix] = (state.counters[prefix] ?? 0) + 1;
  return `F-${prefix}-${state.counters[prefix]}`;
}
