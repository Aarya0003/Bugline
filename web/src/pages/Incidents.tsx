import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { PageHeader, ReplayMenu } from "../components/Layout";
import { ErrorNote, Panel, Select, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { IncidentRows } from "./Overview";

const PAGE = 20;

export function IncidentsPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const severity = params.get("severity") ?? "";
  const status = params.get("status") ?? "";
  const service = params.get("service") ?? "";
  const page = Number(params.get("page") ?? 0);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== "page") next.delete("page");
    setParams(next, { replace: true });
  };
  useEffect(() => {
    const t = setTimeout(() => q !== (params.get("q") ?? "") && set("q", q), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const services = useQuery({ queryKey: ["services"], queryFn: api.services });
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["incidents", { q: params.get("q"), severity, status, service, page }],
    queryFn: () => api.incidents({ q: params.get("q") ?? undefined, severity, status, service, limit: PAGE, offset: page * PAGE }),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  return (
    <>
      <PageHeader title="Incidents" subtitle="Every incident opened by the monitors, with its latest investigation result" actions={<ReplayMenu />} />
      <Panel>
        <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">Search incidents</span>
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
            <input className="input w-full pl-8" placeholder="Search by title, description or INC id" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <Select label="Severity" value={severity} onChange={(v) => set("severity", v)} options={[{ value: "", label: "Any severity" }, { value: "critical", label: "SEV1 critical" }, { value: "high", label: "SEV2 high" }, { value: "medium", label: "SEV3 medium" }, { value: "low", label: "SEV4 low" }]} />
          <Select label="Status" value={status} onChange={(v) => set("status", v)} options={[{ value: "", label: "Any status" }, { value: "active", label: "Active (not resolved)" }, ...["open", "investigating", "identified", "mitigated", "resolved"].map((s) => ({ value: s, label: s }))]} />
          <Select label="Service" value={service} onChange={(v) => set("service", v)} options={[{ value: "", label: "Any service" }, ...(services.data?.services ?? []).map((s) => ({ value: s.id, label: s.id }))]} />
        </div>
        {isLoading ? <Spinner /> : error || !data ? <ErrorNote error={error} retry={refetch} /> : <IncidentRows incidents={data.items} />}
        {data && (
          <div className="flex items-center justify-between border-t border-line-soft px-4 py-2 text-[12px] text-muted">
            <span>
              {data.total} incident{data.total === 1 ? "" : "s"}
              {isFetching && " · refreshing"}
            </span>
            <span className="flex gap-2">
              <button className="btn-ghost h-7" disabled={page === 0} onClick={() => set("page", String(page - 1))}>Previous</button>
              <button className="btn-ghost h-7" disabled={(page + 1) * PAGE >= data.total} onClick={() => set("page", String(page + 1))}>Next</button>
            </span>
          </div>
        )}
      </Panel>
    </>
  );
}
