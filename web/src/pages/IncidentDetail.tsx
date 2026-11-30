import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowLeft, Bell, FlaskConical, GitCommitHorizontal, MessageSquare, Search, Siren, Workflow } from "lucide-react";
import { useCallback, useState } from "react";
import { Link, useParams } from "react-router";
import type { IncidentEvent, IncidentStatus } from "@shared/types";
import { InvestigationPanel } from "../components/Investigation";
import { RemediationPanel } from "../components/Remediation";
import { ServiceGraph } from "../components/ServiceGraph";
import { DeploymentList, LogTable, MetricsGrid, TraceList } from "../components/telemetry";
import { Empty, ErrorNote, Mono, Panel, SeverityBadge, Spinner, StatusBadge, Tabs } from "../components/ui";
import { api } from "../lib/api";
import { clock, dateTime, duration, timeAgo } from "../lib/format";

type Tab = "investigation" | "telemetry" | "timeline";
type TelTab = "logs" | "metrics" | "traces" | "deployments";

const NEXT: Record<IncidentStatus, IncidentStatus[]> = {
  open: ["investigating", "identified", "mitigated", "resolved"],
  investigating: ["identified", "mitigated", "resolved"],
  identified: ["investigating", "mitigated", "resolved"],
  mitigated: ["investigating", "resolved"],
  resolved: ["open"],
};

export function IncidentDetailPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("investigation");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["incident", id], queryFn: () => api.incident(id) });
  const graph = useQuery({ queryKey: ["services"], queryFn: api.services });
  const status = useMutation({
    mutationFn: (s: IncidentStatus) => api.setStatus(id, s),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incident", id] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      qc.invalidateQueries({ queryKey: ["incidents"] });
    },
  });
  const onComplete = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["services"] });
  }, [qc]);

  if (isLoading) return <Spinner label="Loading incident" />;
  if (error || !data) return <ErrorNote error={error} retry={refetch} />;
  const { incident, events, deployments } = data;
  const inv = incident.lastInvestigation;
  const root = inv && inv.topConfidence && inv.topConfidence >= 0.5 ? inv.topService : null;
  const affected = [...new Set([...incident.affectedServices, ...(root ? [root] : [])])];
  const end = incident.resolvedAt ?? Date.now();

  return (
    <>
      <Link to="/incidents" className="mb-3 inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Incidents
      </Link>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
            <Mono className="text-muted">{incident.id}</Mono>
            <SeverityBadge severity={incident.severity} long />
            <StatusBadge status={incident.status} />
            {incident.isSimulated && (
              <span className="inline-flex items-center gap-1 rounded border border-src-deployments/40 px-1.5 py-0.5 text-[11px] text-src-deployments">
                <FlaskConical className="h-3 w-3" aria-hidden /> simulated
              </span>
            )}
          </div>
          <h1 className="mt-1.5 text-[20px] font-semibold leading-snug tracking-tight">{incident.title}</h1>
          <p className="mt-1 text-[12px] text-muted">
            Detected {dateTime(incident.detectedAt)} ({timeAgo(incident.detectedAt)}) · {incident.resolvedAt ? `resolved after ${duration(incident.resolvedAt - incident.detectedAt)}` : `open for ${duration(end - incident.detectedAt)}`}
          </p>
        </div>
        <label className="flex items-center gap-2 text-[12px] text-muted">
          Set status
          <select className="input" value="" onChange={(e) => e.target.value && status.mutate(e.target.value as IncidentStatus)} disabled={status.isPending} aria-label="Change incident status">
            <option value="">{incident.status}</option>
            {NEXT[incident.status].map((s) => (
              <option key={s} value={s}>
                → {s}
              </option>
            ))}
          </select>
        </label>
      </header>
      {status.error && <p className="-mt-3 mb-3 text-[12px] text-sev-critical">{(status.error as Error).message}</p>}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          <Tabs<Tab>
            className="mb-4"
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "investigation", label: "Investigation" },
              { key: "telemetry", label: "Telemetry" },
              { key: "timeline", label: "Timeline", count: events.length },
            ]}
          />
          {tab === "investigation" && <InvestigationPanel incident={incident} onComplete={onComplete} />}
          {tab === "telemetry" && <IncidentTelemetry incidentId={incident.id} onset={incident.startedAt} detectedAt={incident.detectedAt} deployments={deployments} />}
          {tab === "timeline" && <Timeline incidentId={incident.id} events={events} />}
        </div>

        <aside className="space-y-4">
          <Panel title="Description">
            <p className="whitespace-pre-line px-4 py-3 text-[12.5px] leading-relaxed text-fg/85">{incident.description}</p>
          </Panel>
          <Panel title="Blast radius" bodyClass="p-2">
            {graph.data ? <ServiceGraph compact fit nodes={graph.data.services.map((s) => ({ ...s, health: undefined }))} edges={graph.data.dependencies} affected={affected} rootCause={root} /> : <Spinner />}
            <p className="px-2 pb-1 text-[12px] text-muted">
              {root ? (
                <>
                  Suspected root cause <span className="text-fg">{root}</span> ({Math.round((inv?.topConfidence ?? 0) * 100)}%). Affected: {incident.affectedServices.join(", ")}.
                </>
              ) : (
                <>Affected: {incident.affectedServices.join(", ")}. Investigate to locate the root cause.</>
              )}
            </p>
          </Panel>
          <RemediationPanel incidentId={incident.id} />
          <Panel title="Alerts that opened this incident">
            <ul className="divide-y divide-line-soft">
              {incident.detection.map((s) => (
                <li key={`${s.rule}-${s.service}`} className="px-4 py-2 text-[12px]">
                  <p className="text-fg">
                    {s.rule} <span className="text-muted">on {s.service}</span>
                  </p>
                  <p className="text-faint">
                    {s.metric} {s.observed}
                    {s.unit === "%" ? "%" : ` ${s.unit}`} vs threshold {s.threshold} (baseline {s.baseline}) · {clock(s.firedAt)}
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </div>
    </>
  );
}

function IncidentTelemetry({ incidentId, onset, detectedAt, deployments }: { incidentId: string; onset: number; detectedAt: number; deployments: import("@shared/types").Deployment[] }) {
  const [tab, setTab] = useState<TelTab>("logs");
  const [openTrace, setOpenTrace] = useState<string | null>(null);
  const logs = useQuery({ queryKey: ["incident-logs", incidentId], queryFn: () => api.incidentLogs(incidentId), enabled: tab === "logs" });
  const metrics = useQuery({ queryKey: ["incident-metrics", incidentId], queryFn: () => api.incidentMetrics(incidentId), enabled: tab === "metrics" });
  const traces = useQuery({ queryKey: ["incident-traces", incidentId], queryFn: () => api.incidentTraces(incidentId), enabled: tab === "traces" });
  return (
    <Panel>
      <Tabs<TelTab>
        className="px-2"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "logs", label: "Logs" },
          { key: "metrics", label: "Metrics" },
          { key: "traces", label: "Traces" },
          { key: "deployments", label: "Deployments", count: deployments.length },
        ]}
      />
      {tab === "logs" && (logs.isLoading ? <Spinner /> : logs.data ? <LogTable logs={logs.data.items} onTrace={(t) => (setTab("traces"), setOpenTrace(t))} /> : <ErrorNote error={logs.error} />)}
      {tab === "metrics" && (metrics.isLoading ? <Spinner /> : metrics.data ? <MetricsGrid series={metrics.data.items} onset={onset} detectedAt={detectedAt} /> : <ErrorNote error={metrics.error} />)}
      {tab === "traces" && (traces.isLoading ? <Spinner /> : traces.data ? <TraceList traces={traces.data.items} open={openTrace} onOpen={(t) => setOpenTrace(openTrace === t ? null : t)} /> : <ErrorNote error={traces.error} />)}
      {tab === "deployments" && <DeploymentList deployments={deployments} onset={onset} />}
    </Panel>
  );
}

const EVENT_ICON: Record<IncidentEvent["type"], typeof Bell> = {
  alert: Bell,
  detected: Siren,
  deployment: GitCommitHorizontal,
  investigation: Search,
  status_change: Workflow,
  remediation: Workflow,
  note: MessageSquare,
};

function Timeline({ incidentId, events }: { incidentId: string; events: IncidentEvent[] }) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const add = useMutation({ mutationFn: () => api.addNote(incidentId, note), onSuccess: () => (setNote(""), qc.invalidateQueries({ queryKey: ["incident", incidentId] })) });
  return (
    <Panel title="Incident timeline">
      {!events.length ? (
        <Empty title="No events yet" />
      ) : (
        <ol className="relative px-4 py-3">
          {events.map((e) => {
            const Icon = EVENT_ICON[e.type] ?? Workflow;
            return (
              <li key={e.id} className="relative grid grid-cols-[64px_20px_1fr] gap-x-3 pb-3 last:pb-0">
                <Mono className="pt-0.5 text-right text-faint">{clock(e.ts)}</Mono>
                <span className="relative flex justify-center">
                  <span className="absolute bottom-[-12px] top-5 w-px bg-line-soft" aria-hidden />
                  <Icon className={clsx("mt-0.5 h-4 w-4", e.type === "deployment" ? "text-src-deployments" : e.type === "alert" || e.type === "detected" ? "text-sev-critical" : e.type === "investigation" ? "text-accent" : "text-muted")} aria-hidden />
                </span>
                <div className="min-w-0 text-[13px]">
                  <p className="text-fg/90">{e.message}</p>
                  <p className="text-[11px] text-faint">
                    {e.actor} · {dateTime(e.ts)}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <form
        className="flex gap-2 border-t border-line-soft p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (note.trim()) add.mutate();
        }}
      >
        <input className="input flex-1" placeholder="Add a note to the timeline" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} aria-label="Timeline note" />
        <button className="btn-ghost" disabled={!note.trim() || add.isPending}>Add note</button>
      </form>
    </Panel>
  );
}
