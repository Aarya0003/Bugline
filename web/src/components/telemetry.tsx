import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronRight, GitCommitHorizontal, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { Deployment, LogEntry, MetricSeries, Span, TraceSummary } from "@shared/types";
import { api } from "../lib/api";
import { clock, dateTime, duration } from "../lib/format";
import { MetricChart } from "./charts";
import { Empty, ErrorNote, Mono, Select, Spinner } from "./ui";

const LEVEL_CLASS: Record<string, string> = { error: "text-sev-critical", warn: "text-warn", info: "text-muted", debug: "text-faint" };

export function LogTable({ logs, highlight = [], filters = true, onTrace }: { logs: LogEntry[]; highlight?: string[]; filters?: boolean; onTrace?: (traceId: string) => void }) {
  const [q, setQ] = useState("");
  const [level, setLevel] = useState("");
  const [service, setService] = useState("");
  const services = useMemo(() => [...new Set(logs.map((l) => l.service))].sort(), [logs]);
  const hl = new Set(highlight);
  const shown = logs.filter((l) => (!level || l.level === level) && (!service || l.service === service) && (!q || l.message.toLowerCase().includes(q.toLowerCase())));
  return (
    <div>
      {filters && (
        <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
          <label className="relative min-w-[200px] flex-1">
            <span className="sr-only">Search log messages</span>
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-faint" aria-hidden />
            <input className="input w-full pl-8" placeholder="Search messages, e.g. ECONNREFUSED" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <Select label="Level" value={level} onChange={setLevel} options={[{ value: "", label: "All levels" }, ...["error", "warn", "info"].map((v) => ({ value: v, label: v }))]} />
          <Select label="Service" value={service} onChange={setService} options={[{ value: "", label: "All services" }, ...services.map((s) => ({ value: s, label: s }))]} />
          <span className="self-center text-[12px] text-muted">{shown.length} of {logs.length}</span>
        </div>
      )}
      <div className="max-h-[480px] overflow-auto">
        <table className="w-full min-w-[720px] text-left">
          <thead className="sticky top-0 bg-surface text-[11px] text-faint">
            <tr>
              <th className="px-3 py-1.5 font-medium">Time</th>
              <th className="px-2 py-1.5 font-medium">Level</th>
              <th className="px-2 py-1.5 font-medium">Service</th>
              <th className="px-2 py-1.5 font-medium">Message</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 400).map((l) => (
              <tr key={l.id} className={clsx("table-row align-top", hl.has(l.id) && "bg-src-logs/10")}>
                <td className="whitespace-nowrap px-3 py-1"><Mono className="text-muted">{clock(l.ts)}</Mono></td>
                <td className={clsx("px-2 py-1 text-[12px] font-medium", LEVEL_CLASS[l.level])}>{l.level}</td>
                <td className="whitespace-nowrap px-2 py-1 text-[12px] text-muted">{l.service}</td>
                <td className="px-2 py-1">
                  <Mono className="block whitespace-pre-wrap break-words text-fg/90">{l.message}</Mono>
                  <span className="text-[11px] text-faint">
                    {String(l.attrs.version ?? "")} · {String(l.attrs.host ?? "")}
                    {l.traceId && (
                      <>
                        {" · "}
                        {onTrace ? (
                          <button className="text-accent hover:underline" onClick={() => onTrace(l.traceId!)}>
                            trace {l.traceId.slice(0, 8)}
                          </button>
                        ) : (
                          <>trace {l.traceId.slice(0, 8)}</>
                        )}
                      </>
                    )}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <Empty title="No log lines match these filters">Clear the search or pick another level.</Empty>}
      </div>
    </div>
  );
}

export function TraceList({ traces, onOpen, open }: { traces: TraceSummary[]; onOpen: (id: string) => void; open?: string | null }) {
  if (!traces.length) return <Empty title="No traces in this stream" />;
  const max = Math.max(...traces.map((t) => t.durationMs), 1);
  return (
    <ul className="divide-y divide-line-soft">
      {traces.map((t) => (
        <li key={t.traceId}>
          <button className={clsx("grid w-full grid-cols-[70px_1fr_90px] items-center gap-3 px-3 py-2 text-left hover:bg-raised/60 sm:grid-cols-[80px_200px_1fr_90px]", open === t.traceId && "bg-raised")} onClick={() => onOpen(t.traceId)} aria-expanded={open === t.traceId}>
            <Mono className="text-muted">{clock(t.startTs)}</Mono>
            <span className="truncate text-[13px]">
              <span className={t.errorCount ? "text-sev-critical" : "text-fg"}>{t.rootOperation}</span>
              <span className="ml-1.5 text-[11px] text-faint">{t.spanCount} spans</span>
            </span>
            <span className="hidden h-1.5 rounded-full bg-raised sm:block">
              <span className={clsx("block h-full rounded-full", t.errorCount ? "bg-sev-critical/80" : "bg-src-traces")} style={{ width: `${Math.max(2, (t.durationMs / max) * 100)}%` }} />
            </span>
            <span className="text-right text-[12px] tabular-nums text-muted">{duration(t.durationMs)}</span>
          </button>
          {open === t.traceId && <TraceWaterfall traceId={t.traceId} />}
        </li>
      ))}
    </ul>
  );
}

export function TraceWaterfall({ traceId }: { traceId: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ["trace", traceId], queryFn: () => api.trace(traceId) });
  if (isLoading) return <Spinner label="Loading spans" />;
  if (error || !data) return <ErrorNote error={error} />;
  return <Waterfall spans={data.spans} />;
}

export function Waterfall({ spans }: { spans: Span[] }) {
  const root = spans.find((s) => !s.parentId) ?? spans[0];
  const t0 = root.startTs;
  const total = Math.max(...spans.map((s) => s.startTs + s.durationMs - t0), 1);
  const depth = (s: Span): number => (s.parentId ? 1 + depth(spans.find((p) => p.spanId === s.parentId) ?? root) : 0);
  const ordered: Span[] = [];
  const walk = (s: Span) => {
    ordered.push(s);
    spans.filter((c) => c.parentId === s.spanId).sort((a, b) => a.startTs - b.startTs).forEach(walk);
  };
  walk(root);
  return (
    <div className="overflow-x-auto border-t border-line-soft bg-ink/50 px-3 py-2">
      <div className="min-w-[640px] space-y-1">
        {ordered.map((s) => (
          <div key={s.spanId} className="grid grid-cols-[260px_1fr_70px] items-center gap-2 text-[12px]" title={String(s.attrs["error.message"] ?? s.attrs["db.statement"] ?? "")}>
            <span className="truncate" style={{ paddingLeft: depth(s) * 14 }}>
              <span className="text-muted">{s.service}</span> <span className={s.status === "error" ? "text-sev-critical" : "text-fg"}>{s.operation}</span>
            </span>
            <span className="relative h-3 rounded-sm bg-raised/60">
              <span className={clsx("absolute top-0 h-full rounded-sm", s.status === "error" ? "bg-sev-critical/85" : "bg-src-traces/85")} style={{ left: `${((s.startTs - t0) / total) * 100}%`, width: `${Math.max(0.6, (s.durationMs / total) * 100)}%` }} />
            </span>
            <span className="text-right tabular-nums text-muted">{duration(s.durationMs)}</span>
          </div>
        ))}
        {ordered.filter((s) => s.attrs["error.message"]).slice(0, 1).map((s) => (
          <p key={s.spanId} className="pt-1 text-[12px] text-sev-critical">
            <Mono>{String(s.attrs["error.message"])}</Mono>
          </p>
        ))}
      </div>
    </div>
  );
}

export function DeploymentList({ deployments, onset }: { deployments: Deployment[]; onset?: number | null }) {
  if (!deployments.length) return <Empty title="No deployments or config changes in this window" />;
  return (
    <ul className="divide-y divide-line-soft">
      {deployments.map((d) => {
        const delta = onset ? Math.round((onset - d.ts) / 60_000) : null;
        return (
          <li key={d.id} className="flex gap-3 px-4 py-3">
            <GitCommitHorizontal className="mt-0.5 h-4 w-4 shrink-0 text-src-deployments" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-[13px]">
                <span className="font-medium">{d.service}</span>{" "}
                <Mono className="text-muted">{d.previousVersion === d.version ? d.version : `${d.previousVersion} → ${d.version}`}</Mono>
                <span className="ml-2 rounded bg-raised px-1.5 py-0.5 text-[11px] text-muted">{d.changeType}</span>
              </p>
              <p className="mt-0.5 text-[13px] text-fg/85">{d.commitMessage}</p>
              <p className="mt-0.5 text-[12px] text-faint">
                {d.author} · <Mono>{d.commitSha.slice(0, 7)}</Mono> · {dateTime(d.ts)}
                {delta !== null && <span className={clsx("ml-1", delta >= 0 && delta <= 10 ? "text-src-deployments" : "")}> · {delta >= 0 ? `${delta} min before onset` : `${-delta} min after onset`}</span>}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const METRIC_ORDER = ["error_rate", "latency_p95", "request_rate", "hit_ratio", "active_connections", "memory_used", "cpu"];

export function MetricsGrid({ series, onset, detectedAt }: { series: MetricSeries[]; onset?: number | null; detectedAt?: number | null }) {
  const services = [...new Set(series.map((s) => s.service))];
  const [service, setService] = useState(services[0] ?? "");
  const [metric, setMetric] = useState("");
  const shown = series.filter((s) => (!service || s.service === service) && (!metric || s.metric === metric)).sort((a, b) => METRIC_ORDER.indexOf(a.metric) - METRIC_ORDER.indexOf(b.metric));
  return (
    <div>
      <div className="flex flex-wrap gap-2 border-b border-line-soft p-3">
        <Select label="Service" value={service} onChange={setService} options={[{ value: "", label: "All services" }, ...services.map((s) => ({ value: s, label: s }))]} />
        <Select label="Metric" value={metric} onChange={setMetric} options={[{ value: "", label: "All metrics" }, ...[...new Set(series.map((s) => s.metric))].map((m) => ({ value: m, label: m }))]} />
      </div>
      <div className="grid gap-px bg-line-soft sm:grid-cols-2">
        {shown.map((s) => (
          <figure key={s.id} className="bg-surface p-3">
            <figcaption className="mb-1 flex items-baseline justify-between text-[12px]">
              <span><span className="text-muted">{s.service}</span> <span className="font-medium">{s.metric}</span></span>
              <span className="text-faint">{s.unit}</span>
            </figcaption>
            <MetricChart series={s} onset={onset} detectedAt={detectedAt} height={130} />
          </figure>
        ))}
      </div>
      {!shown.length && <Empty title="No series for this selection" />}
    </div>
  );
}

export function ChevronCell() {
  return <ChevronRight className="h-4 w-4 text-faint" aria-hidden />;
}
