import { keepPreviousData, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Bot, Cpu, Search, ShieldCheck, Target } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { PageHeader } from "../components/Layout";
import { ConfidenceBar, Empty, ErrorNote, Mono, Panel, Select, SeverityBadge, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { dateTime, duration } from "../lib/format";

export function HistoryPage() {
  const [q, setQ] = useState("");
  const [engine, setEngine] = useState("");
  const [matched, setMatched] = useState("");
  const [page, setPage] = useState(0);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["investigations", { q, engine, matched, page }],
    queryFn: () => api.investigations({ q: q || undefined, engine, matched, limit: 25, offset: page * 25 }),
    placeholderData: keepPreviousData,
  });
  const evaluated = data?.items.filter((i) => i.matchedGroundTruth !== null) ?? [];
  return (
    <>
      <PageHeader title="Investigation history" subtitle="Every persisted investigation report, with its engine and ground-truth evaluation" />
      <Panel>
        <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">Search investigations</span>
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
            <input className="input w-full pl-8" placeholder="Search hypothesis, incident title or id" value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} />
          </label>
          <Select label="Engine" value={engine} onChange={(v) => (setEngine(v), setPage(0))} options={[{ value: "", label: "Any engine" }, { value: "ai-assisted", label: "AI-assisted" }, { value: "rule-based", label: "Rule-based" }]} />
          <Select label="Ground truth" value={matched} onChange={(v) => (setMatched(v), setPage(0))} options={[{ value: "", label: "Any result" }, { value: "true", label: "Matched ground truth" }, { value: "false", label: "Missed ground truth" }]} />
        </div>
        {isLoading ? (
          <Spinner />
        ) : error || !data ? (
          <ErrorNote error={error} retry={refetch} />
        ) : !data.items.length ? (
          <Empty title="No investigations match">Open an incident and run an investigation.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.items.map((i) => (
              <li key={i.id}>
                <Link to={`/incidents/${i.incidentId}`} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-raised/50 md:grid-cols-[92px_1fr_150px_130px]">
                  <span className="flex items-center gap-2 md:flex-col md:items-start md:gap-1">
                    <Mono className="text-muted">{i.incidentId}</Mono>
                    {i.severity && <SeverityBadge severity={i.severity} />}
                  </span>
                  <span className="col-span-2 min-w-0 md:col-span-1">
                    <span className="block truncate text-[13px] font-medium">{i.topHypothesis ?? (i.status === "failed" ? "Investigation failed" : "No hypothesis")}</span>
                    <span className="block truncate text-[12px] text-faint">{i.incidentTitle}</span>
                  </span>
                  <span className="text-[12px] text-muted">
                    <span className={clsx("inline-flex items-center gap-1", i.engine === "ai-assisted" && "text-accent")}>
                      {i.engine === "ai-assisted" ? <Bot className="h-3.5 w-3.5" aria-hidden /> : <Cpu className="h-3.5 w-3.5" aria-hidden />}
                      {i.engine}
                    </span>
                    <span className="block text-faint">{dateTime(i.startedAt)} · {duration(i.completedAt ? i.completedAt - i.startedAt : null)}</span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    {i.topConfidence !== null && <ConfidenceBar value={i.topConfidence} />}
                    {i.matchedGroundTruth === true && <span className="inline-flex items-center gap-1 text-[11px] text-ok"><ShieldCheck className="h-3.5 w-3.5" aria-hidden />matched ground truth</span>}
                    {i.matchedGroundTruth === false && <span className="inline-flex items-center gap-1 text-[11px] text-warn"><Target className="h-3.5 w-3.5" aria-hidden />missed ground truth</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {data && (
          <div className="flex items-center justify-between border-t border-line-soft px-4 py-2 text-[12px] text-muted">
            <span>
              {data.total} investigation(s){evaluated.length ? ` · ${evaluated.filter((e) => e.matchedGroundTruth).length}/${evaluated.length} on this page matched ground truth` : ""}
            </span>
            <span className="flex gap-2">
              <button className="btn-ghost h-7" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn-ghost h-7" disabled={(page + 1) * 25 >= data.total} onClick={() => setPage(page + 1)}>Next</button>
            </span>
          </div>
        )}
      </Panel>
    </>
  );
}
