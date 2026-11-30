import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { PageHeader } from "../components/Layout";
import { ServiceGraph } from "../components/ServiceGraph";
import { DeploymentList, LogTable, MetricsGrid, TraceList } from "../components/telemetry";
import { ErrorNote, Panel, Select, Spinner, Tabs } from "../components/ui";
import { api } from "../lib/api";
import { dateTime } from "../lib/format";

type Tab = "logs" | "metrics" | "traces" | "deployments" | "graph";

export function TelemetryPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "logs";
  const run = params.get("run") ?? "";
  const service = params.get("service") ?? "";
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };
  const streams = useQuery({ queryKey: ["streams"], queryFn: api.streams });
  const services = useQuery({ queryKey: ["services"], queryFn: api.services });
  const streamOptions = [{ value: "", label: "All streams" }, ...(streams.data?.items ?? []).map((s) => ({ value: s.runId, label: `${s.incidentId ?? s.runId} · ${s.scenario} · ${dateTime(s.anchorTs)}` }))];
  return (
    <>
      <PageHeader title="Telemetry" subtitle="Explore the simulated logs, metrics, traces and deployments. Each scenario replay writes one telemetry stream." />
      <Panel>
        <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
          <Select className="min-w-[260px] max-w-full" label="Telemetry stream" value={run} onChange={(v) => set("run", v)} options={streamOptions} />
          <Select label="Service" value={service} onChange={(v) => set("service", v)} options={[{ value: "", label: "All services" }, ...(services.data?.services ?? []).map((s) => ({ value: s.id, label: s.id }))]} />
        </div>
        <Tabs<Tab>
          className="px-2"
          value={tab}
          onChange={(t) => set("tab", t)}
          tabs={[
            { key: "logs", label: "Logs" },
            { key: "metrics", label: "Metrics" },
            { key: "traces", label: "Distributed traces" },
            { key: "deployments", label: "Deployments" },
            { key: "graph", label: "Dependency graph" },
          ]}
        />
        {tab === "logs" && <LogsExplorer run={run} service={service} />}
        {tab === "metrics" && <MetricsExplorer run={run || streams.data?.items[0]?.runId || ""} service={service} />}
        {tab === "traces" && <TracesExplorer run={run} service={service} />}
        {tab === "deployments" && <DeploymentsExplorer run={run} service={service} />}
        {tab === "graph" && (services.data ? <div className="p-4"><ServiceGraph nodes={services.data.services} edges={services.data.dependencies} selected={service || null} onSelect={(id) => set("service", id === service ? "" : id)} /></div> : <Spinner />)}
      </Panel>
    </>
  );
}

function LogsExplorer({ run, service }: { run: string; service: string }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [level, setLevel] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data, isLoading, error } = useQuery({ queryKey: ["logs", run, service, level, debounced], queryFn: () => api.logs({ run, service, level, q: debounced, limit: 300 }), placeholderData: keepPreviousData });
  return (
    <>
      <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
        <label className="relative min-w-[220px] flex-1">
          <span className="sr-only">Search all logs</span>
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
          <input className="input w-full pl-8" placeholder="Server-side search, e.g. timeout, TypeError, ECONNREFUSED" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <Select label="Level" value={level} onChange={setLevel} options={[{ value: "", label: "All levels" }, ...["error", "warn", "info"].map((v) => ({ value: v, label: v }))]} />
        {data && <span className="self-center text-[12px] text-muted">showing {data.items.length} of {data.total.toLocaleString()}</span>}
      </div>
      {isLoading ? <Spinner /> : error || !data ? <ErrorNote error={error} /> : <LogTable logs={data.items} filters={false} />}
    </>
  );
}

function MetricsExplorer({ run, service }: { run: string; service: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["metrics", run, service], queryFn: () => api.metrics({ run, service: service || undefined }), enabled: Boolean(run) });
  if (!run) return <p className="p-4 text-[13px] text-muted">Pick a telemetry stream to chart its metrics.</p>;
  if (isLoading) return <Spinner />;
  if (error || !data) return <ErrorNote error={error} />;
  return <MetricsGrid key={`${run}-${service}`} series={data.items} />;
}

function TracesExplorer({ run, service }: { run: string; service: string }) {
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["traces", run, service, status], queryFn: () => api.traces({ run, service, status, limit: 60 }) });
  return (
    <>
      <div className="flex gap-2 border-b border-line-soft p-3">
        <Select label="Trace status" value={status} onChange={setStatus} options={[{ value: "", label: "All traces" }, { value: "error", label: "With errors" }, { value: "ok", label: "Successful" }]} />
      </div>
      {isLoading ? <Spinner /> : error || !data ? <ErrorNote error={error} /> : <TraceList traces={data.items} open={open} onOpen={(t) => setOpen(open === t ? null : t)} />}
    </>
  );
}

function DeploymentsExplorer({ run, service }: { run: string; service: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["deployments", run, service], queryFn: () => api.deployments({ run, service, limit: 100 }) });
  if (isLoading) return <Spinner />;
  if (error || !data) return <ErrorNote error={error} />;
  return <DeploymentList deployments={data.items} />;
}
