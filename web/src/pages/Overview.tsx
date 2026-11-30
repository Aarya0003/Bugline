import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Link, useNavigate } from "react-router";
import type { Incident, ServiceHealth } from "@shared/types";
import { ActivityChart, SeverityBars } from "../components/charts";
import { PageHeader, ReplayMenu } from "../components/Layout";
import { ServiceGraph } from "../components/ServiceGraph";
import { Empty, ErrorNote, HealthDot, Panel, SeverityBadge, Spinner, StatusBadge } from "../components/ui";
import { api } from "../lib/api";
import { minutesLabel, num, timeAgo } from "../lib/format";

export function OverviewPage() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["overview"], queryFn: api.overview, refetchInterval: 20_000 });
  const graph = useQuery({ queryKey: ["services"], queryFn: api.services });
  const navigate = useNavigate();
  if (isLoading) return <Spinner label="Loading overview" />;
  if (error || !data) return <ErrorNote error={error} retry={refetch} />;
  const t = data.totals;
  const unhealthy = data.services.filter((s) => s.health !== "healthy");
  const root = data.services.find((s) => s.health === "down")?.id ?? null;
  return (
    <>
      <PageHeader title="Overview" subtitle="Incident health across the simulated checkout platform" actions={<ReplayMenu />} />

      <section aria-label="Key figures" className="panel mb-4 grid grid-cols-2 divide-line-soft sm:grid-cols-3 xl:grid-cols-6 [&>*]:border-line-soft">
        <Kpi label="Active incidents" value={t.active} tone={t.active ? "bad" : "ok"} sub={t.active ? `${data.status.open} open, ${t.active - data.status.open} in progress` : "all clear"} />
        <Kpi label="Total incidents" value={t.total} sub="last 14 days" />
        <Kpi label="Resolved" value={t.resolved} sub={`${t.total ? Math.round((t.resolved / t.total) * 100) : 0}% of total`} />
        <Kpi label="Mean time to resolve" value={minutesLabel(t.mttrMinutes)} sub="detected → resolved" />
        <Kpi label="Investigations" value={t.investigations} sub="persisted reports" />
        <Kpi label="Root cause accuracy" value={t.accuracy === null ? "—" : `${num(t.accuracy, 0)}%`} sub="top hypothesis vs scenario ground truth" />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.6fr_1fr]">
        <Panel title="Service map" actions={<Link to="/services" className="text-[12px] text-accent hover:underline">Open services</Link>} bodyClass="p-3">
          {graph.data ? (
            <ServiceGraph
              compact
              nodes={graph.data.services}
              edges={graph.data.dependencies}
              affected={unhealthy.map((s) => s.id)}
              rootCause={root}
              onSelect={(id) => navigate(`/services?focus=${id}`)}
            />
          ) : (
            <Spinner />
          )}
          <p className="mt-1 px-1 text-[12px] text-muted">
            {unhealthy.length ? `${unhealthy.length} service(s) impacted by active incidents. Orange edges show where failures propagate.` : "All services healthy."}
          </p>
        </Panel>
        <Panel title="Service health">
          <ServiceHealthTable services={data.services} />
        </Panel>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1fr] xl:grid-cols-[1.6fr_1fr]">
        <Panel title="Incident activity" bodyClass="px-4 py-3">
          <ActivityChart data={data.activity} />
        </Panel>
        <Panel title="Severity distribution" bodyClass="px-4 py-4">
          <SeverityBars counts={data.severity} />
        </Panel>
      </div>

      <Panel className="mt-4" title="Recent incidents" actions={<Link to="/incidents" className="text-[12px] text-accent hover:underline">All incidents</Link>}>
        <IncidentRows incidents={data.recent} />
      </Panel>
    </>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "bad" | "ok" }) {
  return (
    <div className="border-b border-r px-4 py-3 last:border-r-0 xl:border-b-0">
      <p className="text-[12px] text-muted">{label}</p>
      <p className={clsx("mt-0.5 text-[22px] font-semibold tabular-nums tracking-tight", tone === "bad" ? "text-sev-critical" : "text-fg")}>{value}</p>
      {sub && <p className="text-[11px] leading-snug text-faint">{sub}</p>}
    </div>
  );
}

export function ServiceHealthTable({ services }: { services: ServiceHealth[] }) {
  return (
    <table className="w-full text-left text-[13px]">
      <thead className="text-[11px] text-faint">
        <tr>
          <th className="px-4 py-1.5 font-medium">Service</th>
          <th className="px-2 py-1.5 text-right font-medium">Errors</th>
          <th className="px-2 py-1.5 text-right font-medium">p95</th>
          <th className="px-4 py-1.5 text-right font-medium">Incidents</th>
        </tr>
      </thead>
      <tbody>
        {services.map((s) => (
          <tr key={s.id} className="table-row">
            <td className="px-4 py-1.5">
              <span className="flex items-center gap-2">
                <HealthDot health={s.health} />
                <span className="truncate">{s.id}</span>
              </span>
            </td>
            <td className={clsx("px-2 py-1.5 text-right tabular-nums", (s.errorRate ?? 0) > 2 ? "text-sev-critical" : "text-muted")}>{s.errorRate === null ? "—" : `${num(s.errorRate)}%`}</td>
            <td className="px-2 py-1.5 text-right tabular-nums text-muted">{s.latencyP95 === null ? "—" : `${num(s.latencyP95, 0)} ms`}</td>
            <td className="px-4 py-1.5 text-right tabular-nums">{s.activeIncidents || <span className="text-faint">0</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function IncidentRows({ incidents }: { incidents: Incident[] }) {
  if (!incidents.length) return <Empty title="No incidents match">Replay a scenario to generate one.</Empty>;
  return (
    <ul className="divide-y divide-line-soft">
      {incidents.map((i) => (
        <li key={i.id}>
          <Link to={`/incidents/${i.id}`} className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-raised/50 md:grid-cols-[52px_84px_1fr_200px_110px]">
            <SeverityBadge severity={i.severity} />
            <span className="font-mono text-[12px] text-muted md:order-none">{i.id}</span>
            <span className="col-span-2 min-w-0 md:col-span-1">
              <span className="block truncate text-[13px] font-medium">{i.title}</span>
              <span className="block truncate text-[12px] text-faint">{i.affectedServices.join(", ")}</span>
            </span>
            <span className="col-span-2 truncate text-[12px] text-muted md:col-span-1">
              {i.lastInvestigation?.topHypothesis ? (
                <>
                  <span className="text-faint">Likely: </span>
                  {i.lastInvestigation.topHypothesis}
                </>
              ) : (
                <span className="text-faint">Not investigated</span>
              )}
            </span>
            <span className="col-span-2 flex items-center justify-between gap-2 md:col-span-1 md:flex-col md:items-end md:gap-0">
              <StatusBadge status={i.status} />
              <span className="text-[11px] text-faint">{timeAgo(i.detectedAt)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
