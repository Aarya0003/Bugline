import type {
  Deployment,
  HealthInfo,
  Incident,
  IncidentEvent,
  InvestigationEvent,
  InvestigationReport,
  InvestigationSummary,
  LogEntry,
  MetricSeries,
  Overview,
  Paginated,
  RemediationAction,
  ScenarioInfo,
  ServiceDependency,
  ServiceHealth,
  Span,
  TraceSummary,
} from "@shared/types";

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.details);
  return data as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const api = {
  health: () => request<HealthInfo>("GET", "/api/health"),
  bootstrap: () => request<{ done: boolean; processed: number; total: number; claimed: number }>("POST", "/api/bootstrap"),
  overview: () => request<Overview>("GET", "/api/overview"),
  incidents: (p: { q?: string; severity?: string; status?: string; service?: string; limit?: number; offset?: number }) => request<Paginated<Incident>>("GET", `/api/incidents${qs(p)}`),
  incident: (id: string) => request<{ incident: Incident; events: IncidentEvent[]; deployments: Deployment[] }>("GET", `/api/incidents/${id}`),
  setStatus: (id: string, status: string, note?: string) => request<{ incident: Incident }>("PATCH", `/api/incidents/${id}/status`, { status, note, actor: operatorName() }),
  addNote: (id: string, message: string) => request<{ events: IncidentEvent[] }>("POST", `/api/incidents/${id}/notes`, { message, actor: operatorName() }),
  incidentLogs: (id: string) => request<{ items: LogEntry[]; total: number }>("GET", `/api/incidents/${id}/telemetry?type=logs`),
  incidentMetrics: (id: string) => request<{ items: MetricSeries[] }>("GET", `/api/incidents/${id}/telemetry?type=metrics`),
  incidentTraces: (id: string) => request<{ items: TraceSummary[] }>("GET", `/api/incidents/${id}/telemetry?type=traces`),
  incidentInvestigations: (id: string) => request<Paginated<InvestigationSummary>>("GET", `/api/incidents/${id}/investigations`),
  remediations: (id: string) => request<{ items: RemediationAction[] }>("GET", `/api/incidents/${id}/remediations`),
  approve: (id: string, confirm: string) => request<{ action: RemediationAction }>("POST", `/api/remediations/${id}/approve`, { approver: operatorName(), confirm }),
  reject: (id: string, reason?: string) => request<{ action: RemediationAction }>("POST", `/api/remediations/${id}/reject`, { actor: operatorName(), reason }),
  execute: (id: string) => request<{ action: RemediationAction; mitigated: boolean }>("POST", `/api/remediations/${id}/execute`, { actor: operatorName() }),
  investigations: (p: { q?: string; engine?: string; matched?: string; limit?: number; offset?: number }) => request<Paginated<InvestigationSummary>>("GET", `/api/investigations${qs(p)}`),
  investigation: (id: string) => request<{ report: InvestigationReport }>("GET", `/api/investigations/${id}`),
  services: () => request<{ services: ServiceHealth[]; dependencies: ServiceDependency[] }>("GET", "/api/services"),
  scenarios: () => request<{ items: ScenarioInfo[] }>("GET", "/api/scenarios"),
  trigger: (key: string) => request<{ incident: Incident; seed: number }>("POST", `/api/scenarios/${key}/trigger`, {}),
  streams: () => request<{ items: { runId: string; scenario: string; anchorTs: number; incidentId: string | null; title: string | null }[] }>("GET", "/api/telemetry/streams"),
  logs: (p: { run?: string; service?: string; level?: string; q?: string; limit?: number; offset?: number }) => request<{ items: LogEntry[]; total: number }>("GET", `/api/telemetry/logs${qs(p)}`),
  metrics: (p: { run: string; service?: string; metric?: string }) => request<{ items: MetricSeries[] }>("GET", `/api/telemetry/metrics${qs(p)}`),
  traces: (p: { run?: string; service?: string; status?: string; limit?: number }) => request<{ items: TraceSummary[] }>("GET", `/api/telemetry/traces${qs(p)}`),
  trace: (traceId: string) => request<{ traceId: string; spans: Span[] }>("GET", `/api/telemetry/traces/${traceId}`),
  deployments: (p: { run?: string; service?: string; limit?: number }) => request<{ items: Deployment[] }>("GET", `/api/telemetry/deployments${qs(p)}`),
};

/** Streams a new investigation over Server-Sent Events (POST, so we parse the stream manually). */
export async function streamInvestigation(incidentId: string, onEvent: (e: InvestigationEvent) => void, signal?: AbortSignal) {
  const res = await fetch(`/api/incidents/${incidentId}/investigations`, { method: "POST", signal, headers: { accept: "text/event-stream" } });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error ?? `Investigation failed to start (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) onEvent(JSON.parse(data) as InvestigationEvent);
    }
  }
}

export function operatorName(): string {
  return localStorage.getItem("tracemind.operator") || "on-call engineer";
}
export function setOperatorName(name: string) {
  localStorage.setItem("tracemind.operator", name.trim().slice(0, 64) || "on-call engineer");
}
