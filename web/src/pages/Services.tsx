import { useQuery } from "@tanstack/react-query";
import { useSearchParams, Link } from "react-router";
import { PageHeader } from "../components/Layout";
import { ServiceGraph } from "../components/ServiceGraph";
import { ErrorNote, HealthDot, Mono, Panel, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { num } from "../lib/format";
import { IncidentRows } from "./Overview";

export function ServicesPage() {
  const [params, setParams] = useSearchParams();
  const focus = params.get("focus");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["services"], queryFn: api.services, refetchInterval: 20_000 });
  const incidents = useQuery({ queryKey: ["incidents", "service", focus], queryFn: () => api.incidents({ service: focus!, limit: 8 }), enabled: Boolean(focus) });
  if (isLoading) return <Spinner label="Loading services" />;
  if (error || !data) return <ErrorNote error={error} retry={refetch} />;
  const selected = data.services.find((s) => s.id === focus) ?? null;
  const root = data.services.find((s) => s.health === "down")?.id ?? null;
  const calls = data.dependencies.filter((d) => d.source === focus);
  const calledBy = data.dependencies.filter((d) => d.target === focus);
  return (
    <>
      <PageHeader title="Services" subtitle="Dependency graph of the simulated platform. Select a service to see its health, dependencies and incidents." />
      <Panel title="Dependency graph" bodyClass="p-4" actions={<Legend />}>
        <ServiceGraph nodes={data.services} edges={data.dependencies} affected={data.services.filter((s) => s.health !== "healthy").map((s) => s.id)} rootCause={root} selected={focus} onSelect={(id) => setParams(id === focus ? {} : { focus: id }, { replace: true })} />
      </Panel>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[360px_1fr]">
        <Panel title={selected ? selected.name : "Service details"}>
          {selected ? (
            <div className="space-y-3 px-4 py-3 text-[13px]">
              <p className="flex items-center gap-2">
                <HealthDot health={selected.health} /> <span className="capitalize">{selected.health}</span>
                <span className="text-faint">· {selected.activeIncidents} active incident(s)</span>
              </p>
              <p className="text-muted">{selected.description}</p>
              <dl className="grid grid-cols-[110px_1fr] gap-y-1 text-[12px]">
                <dt className="text-faint">Id</dt><dd><Mono>{selected.id}</Mono></dd>
                <dt className="text-faint">Kind</dt><dd>{selected.kind}</dd>
                <dt className="text-faint">Team</dt><dd>{selected.team}</dd>
                <dt className="text-faint">Runtime</dt><dd>{selected.runtime}</dd>
                <dt className="text-faint">Version</dt><dd><Mono>{selected.version}</Mono></dd>
                <dt className="text-faint">Error rate</dt><dd>{selected.errorRate === null ? "—" : `${num(selected.errorRate)}%`}</dd>
                <dt className="text-faint">p95 latency</dt><dd>{selected.latencyP95 === null ? "—" : `${num(selected.latencyP95, 0)} ms`}</dd>
                <dt className="text-faint">Calls</dt><dd>{calls.map((d) => `${d.target} (${d.protocol})`).join(", ") || "—"}</dd>
                <dt className="text-faint">Called by</dt><dd>{calledBy.map((d) => d.source).join(", ") || "—"}</dd>
              </dl>
              <Link className="text-[12px] text-accent hover:underline" to={`/telemetry?service=${selected.id}`}>Open telemetry for {selected.id}</Link>
            </div>
          ) : (
            <p className="px-4 py-6 text-[13px] text-muted">Select a node in the graph.</p>
          )}
        </Panel>
        <Panel title={selected ? `Incidents involving ${selected.id}` : "All services"}>
          {selected ? (
            incidents.isLoading ? <Spinner /> : <IncidentRows incidents={incidents.data?.items ?? []} />
          ) : (
            <ul className="divide-y divide-line-soft">
              {data.services.map((s) => (
                <li key={s.id}>
                  <button className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-raised/50" onClick={() => setParams({ focus: s.id })}>
                    <HealthDot health={s.health} />
                    <span className="w-40 shrink-0 font-medium">{s.id}</span>
                    <span className="truncate text-[12px] text-muted">{s.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}

function Legend() {
  return (
    <span className="hidden flex-wrap gap-3 text-[11px] text-muted sm:flex">
      <span className="flex items-center gap-1"><HealthDot health="healthy" /> healthy</span>
      <span className="flex items-center gap-1"><HealthDot health="degraded" /> degraded</span>
      <span className="flex items-center gap-1"><HealthDot health="down" /> suspected root cause</span>
      <span className="flex items-center gap-1"><span className="h-0.5 w-4 bg-sev-high" /> failure path</span>
    </span>
  );
}
