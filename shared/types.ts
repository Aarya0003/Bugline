// Shared domain model for TraceMind (used by the Worker API and the React UI).

export type Severity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "open" | "investigating" | "identified" | "mitigated" | "resolved";
export type ServiceKind = "gateway" | "service" | "database" | "cache";
export type HealthState = "healthy" | "degraded" | "down";
export type LogLevel = "debug" | "info" | "warn" | "error";
export type ScenarioKey = "db-latency-spike" | "bad-deploy" | "cache-failure";

export const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
export const INCIDENT_STATUSES: IncidentStatus[] = ["open", "investigating", "identified", "mitigated", "resolved"];

export interface Service {
  id: string;
  name: string;
  kind: ServiceKind;
  team: string;
  tier: number;
  description: string;
  runtime: string;
  version: string;
}

export interface ServiceDependency {
  source: string;
  target: string;
  protocol: "http" | "sql" | "redis";
}

export interface ServiceHealth extends Service {
  health: HealthState;
  activeIncidents: number;
  errorRate: number | null;
  latencyP95: number | null;
  requestRate: number | null;
}

export interface Incident {
  id: string;
  number: number;
  title: string;
  description: string;
  severity: Severity;
  status: IncidentStatus;
  affectedServices: string[];
  startedAt: number;
  detectedAt: number;
  resolvedAt: number | null;
  runId: string | null;
  scenario: ScenarioKey | null;
  isSimulated: boolean;
  detection: DetectionSignal[];
  createdAt: number;
  updatedAt: number;
  lastInvestigation?: InvestigationSummary | null;
}

export interface DetectionSignal {
  rule: string;
  service: string;
  metric: string;
  observed: number;
  threshold: number;
  baseline: number;
  unit: string;
  firedAt: number;
  severity: Severity;
}

export interface IncidentEvent {
  id: number;
  incidentId: string;
  ts: number;
  type: "detected" | "status_change" | "note" | "investigation" | "remediation" | "deployment" | "alert";
  message: string;
  actor: string;
  data?: Record<string, unknown> | null;
}

export interface LogEntry {
  id: string;
  runId: string;
  ts: number;
  service: string;
  level: LogLevel;
  message: string;
  traceId: string | null;
  attrs: Record<string, unknown>;
}

export interface MetricSeries {
  id: string;
  runId: string;
  service: string;
  metric: string;
  unit: string;
  startTs: number;
  stepMs: number;
  points: number[];
}

export interface Span {
  spanId: string;
  traceId: string;
  parentId: string | null;
  runId: string;
  service: string;
  operation: string;
  startTs: number;
  durationMs: number;
  status: "ok" | "error";
  attrs: Record<string, unknown>;
}

export interface TraceSummary {
  traceId: string;
  runId: string;
  rootService: string;
  rootOperation: string;
  startTs: number;
  durationMs: number;
  spanCount: number;
  errorCount: number;
  services: string[];
}

export interface Deployment {
  id: string;
  runId: string;
  service: string;
  version: string;
  previousVersion: string;
  ts: number;
  author: string;
  commitSha: string;
  commitMessage: string;
  changeType: "deploy" | "config" | "rollback";
  status: "succeeded" | "failed" | "rolled_back";
}

// ---------------------------------------------------------------------------
// Investigation
// ---------------------------------------------------------------------------

export type FindingSource = "logs" | "metrics" | "traces" | "deployments" | "topology";

export interface Finding {
  id: string; // e.g. F-MET-3 — referenced by hypotheses as evidence
  source: FindingSource;
  service: string;
  kind: string; // e.g. metric_anomaly, new_error_signature, error_origin, deploy_before_onset
  title: string;
  detail: string;
  ts: number | null; // onset / event time
  strength: number; // 0..1 how anomalous / how strong
  refs: {
    logIds?: string[];
    traceIds?: string[];
    spanIds?: string[];
    metric?: string;
    deploymentId?: string;
  };
  data?: Record<string, unknown>;
}

export type HypothesisCategory =
  | "deployment_regression"
  | "database_saturation"
  | "cache_failure"
  | "dependency_failure"
  | "traffic_surge";

export interface EvidenceRef {
  findingId: string;
  weight: number;
  reason: string;
}

export interface Hypothesis {
  id: string;
  rank: number;
  category: HypothesisCategory;
  service: string; // suspected root-cause service
  title: string;
  explanation: string;
  confidence: number; // 0..1
  confidenceLabel: "high" | "medium" | "low";
  ruleScore: number;
  aiAdjustment: number | null;
  aiRationale: string | null;
  supportingEvidence: EvidenceRef[];
  contradictoryEvidence: EvidenceRef[];
  relatedEventIds: string[]; // log ids / deployment ids
  affectedServices: string[];
  nextSteps: string[];
}

export type StepKey =
  | "context"
  | "logs"
  | "metrics"
  | "traces"
  | "deployments"
  | "topology"
  | "correlate"
  | "synthesize"
  | "ai"
  | "remediation";

export interface InvestigationStep {
  key: StepKey;
  name: string;
  status: "pending" | "running" | "completed" | "skipped" | "failed";
  startedAt: number | null;
  durationMs: number | null;
  sourcesInspected: string[];
  recordsExamined: number;
  findingsCount: number;
  summary: string;
}

export interface CorrelatedEvent {
  id: string;
  ts: number;
  service: string;
  source: FindingSource;
  label: string;
  findingId?: string;
}

export interface RemediationProposal {
  kind: "rollback" | "inspect_db" | "inspect_cache" | "scale" | "review_service" | "kill_query" | "restart";
  title: string;
  description: string;
  risk: "low" | "medium" | "high";
  hypothesisId: string;
  service: string;
  commandPreview: string; // shown to the human, never executed
}

export interface RuledOut {
  title: string;
  reason: string;
  findingIds: string[];
}

export interface GroundTruthEvaluation {
  scenario: ScenarioKey;
  expectedCategory: HypothesisCategory;
  expectedService: string;
  topMatched: boolean;
  rankOfTruth: number | null;
}

export interface InvestigationReport {
  id: string;
  incidentId: string;
  status: "running" | "completed" | "failed";
  engine: "ai-assisted" | "rule-based";
  model: string | null;
  aiNote: string | null; // why AI was or was not used
  startedAt: number;
  completedAt: number | null;
  window: { from: number; to: number; onset: number | null };
  steps: InvestigationStep[];
  findings: Finding[];
  correlatedEvents: CorrelatedEvent[];
  hypotheses: Hypothesis[];
  summary: string;
  uncertainty: string;
  ruledOut: RuledOut[];
  remediations: RemediationProposal[];
  evaluation: GroundTruthEvaluation | null;
  error?: string | null;
}

export interface InvestigationSummary {
  id: string;
  incidentId: string;
  incidentTitle?: string;
  severity?: Severity;
  status: InvestigationReport["status"];
  engine: InvestigationReport["engine"];
  model: string | null;
  startedAt: number;
  completedAt: number | null;
  topHypothesis: string | null;
  topService: string | null;
  topConfidence: number | null;
  matchedGroundTruth: boolean | null;
}

export type InvestigationEvent =
  | { type: "started"; investigationId: string; steps: InvestigationStep[] }
  | { type: "step"; step: InvestigationStep }
  | { type: "finding"; finding: Finding }
  | { type: "hypotheses"; hypotheses: Hypothesis[] }
  | { type: "report"; report: InvestigationReport }
  | { type: "error"; message: string };

export interface RemediationAction {
  id: string;
  incidentId: string;
  investigationId: string | null;
  hypothesisId: string | null;
  kind: RemediationProposal["kind"];
  title: string;
  description: string;
  service: string;
  risk: RemediationProposal["risk"];
  commandPreview: string;
  status: "proposed" | "approved" | "executed" | "rejected";
  approvedBy: string | null;
  approvedAt: number | null;
  executedAt: number | null;
  result: string | null;
  createdAt: number;
}

export interface ScenarioInfo {
  key: ScenarioKey;
  name: string;
  summary: string;
  expectedRootCause: string;
}

export interface Overview {
  totals: { total: number; active: number; resolved: number; mttrMinutes: number | null; investigations: number; accuracy: number | null };
  severity: Record<Severity, number>;
  status: Record<IncidentStatus, number>;
  activity: { day: string; opened: number; resolved: number }[];
  services: ServiceHealth[];
  recent: Incident[];
}

export interface Paginated<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface HealthInfo {
  ok: boolean;
  version: string;
  env: string;
  db: boolean;
  ai: { bound: boolean; enabled: boolean; model: string | null };
  adminResetEnabled: boolean;
  seededAt: number | null;
}
