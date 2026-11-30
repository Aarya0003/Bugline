import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Bot, Check, CircleDashed, CircleSlash, Cpu, Loader2, Play, RotateCcw, ShieldCheck, Target, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CorrelatedEvent, Finding, FindingSource, Hypothesis, Incident, InvestigationReport, InvestigationStep, StepKey } from "@shared/types";
import { api, streamInvestigation } from "../lib/api";
import { clock, dateTime, duration } from "../lib/format";
import { ConfidenceBar, Empty, ErrorNote, Mono, Panel, SOURCE_BG, SourceChip, Spinner } from "./ui";

const STEP_SOURCE: Partial<Record<StepKey, FindingSource>> = { logs: "logs", metrics: "metrics", traces: "traces", deployments: "deployments", topology: "topology" };
const CATEGORY_LABEL: Record<Hypothesis["category"], string> = {
  deployment_regression: "Deployment regression",
  database_saturation: "Database saturation",
  cache_failure: "Cache failure",
  dependency_failure: "In-service fault",
  traffic_surge: "Traffic surge",
};

interface LiveState {
  steps: InvestigationStep[];
  findings: Finding[];
  hypotheses: Hypothesis[];
  report: InvestigationReport | null;
}

export function InvestigationPanel({ incident, onComplete }: { incident: Incident; onComplete?: (r: InvestigationReport) => void }) {
  const qc = useQueryClient();
  const lastId = incident.lastInvestigation?.id;
  const saved = useQuery({ queryKey: ["investigation", lastId], queryFn: () => api.investigation(lastId!), enabled: Boolean(lastId) });
  const [live, setLive] = useState<LiveState | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const start = async () => {
    setError(null);
    setRunning(true);
    setLive({ steps: [], findings: [], hypotheses: [], report: null });
    abort.current = new AbortController();
    try {
      await streamInvestigation(
        incident.id,
        (e) => {
          setLive((s) => {
            if (!s) return s;
            switch (e.type) {
              case "started":
                return { ...s, steps: e.steps };
              case "step":
                return { ...s, steps: s.steps.map((x) => (x.key === e.step.key ? e.step : x)) };
              case "finding":
                return { ...s, findings: [...s.findings, e.finding] };
              case "hypotheses":
                return { ...s, hypotheses: e.hypotheses };
              case "report":
                return { ...s, report: e.report, steps: e.report.steps, findings: e.report.findings, hypotheses: e.report.hypotheses };
              case "error":
                setError(new Error(e.message));
                return s;
              default:
                return s;
            }
          });
        },
        abort.current.signal,
      );
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError(err);
    } finally {
      setRunning(false);
      qc.invalidateQueries({ queryKey: ["incident", incident.id] });
      qc.invalidateQueries({ queryKey: ["remediations", incident.id] });
      qc.invalidateQueries({ queryKey: ["overview"] });
      qc.invalidateQueries({ queryKey: ["investigations"] });
    }
  };

  useEffect(() => {
    if (live?.report && onComplete) onComplete(live.report);
  }, [live?.report, onComplete]);

  const report = live?.report ?? (live ? null : saved.data?.report ?? null);
  const steps = live?.steps ?? report?.steps ?? [];
  const findings = live?.findings ?? report?.findings ?? [];
  const hypotheses = live?.hypotheses ?? report?.hypotheses ?? [];

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="font-medium">{running ? "Investigation running" : report ? "Latest investigation" : "Not investigated yet"}</p>
          <p className="text-[12px] text-muted">
            {running
              ? "Each step below is reported by the engine as it actually runs."
              : report
                ? `${report.id} · ${dateTime(report.startedAt)} · ${report.findings.length} findings from ${new Set(report.findings.map((f) => f.source)).size} sources`
                : "Runs the log, metrics, trace, deployment and dependency investigators, then ranks root-cause hypotheses."}
          </p>
        </div>
        <button className="btn-primary" onClick={start} disabled={running}>
          {running ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : report ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
          {running ? "Investigating…" : report ? "Re-run investigation" : "Investigate incident"}
        </button>
      </div>
      {error ? <ErrorNote error={error} /> : null}
      {saved.isLoading && !live && <Spinner label="Loading the last investigation" />}

      {steps.length > 0 && <StepList steps={steps} />}
      {report && <ReportSummary report={report} />}
      {hypotheses.length > 0 && <Hypotheses hypotheses={hypotheses} findings={findings} />}
      {report && report.correlatedEvents.length > 0 && <EvidenceTimeline events={report.correlatedEvents} window={report.window} />}
      {report && report.ruledOut.length > 0 && (
        <Panel title="Alternatives checked and ruled out">
          <ul className="divide-y divide-line-soft">
            {report.ruledOut.map((r) => (
              <li key={r.title} className="flex gap-2.5 px-4 py-2.5 text-[13px]">
                <CircleSlash className="mt-0.5 h-4 w-4 shrink-0 text-faint" aria-hidden />
                <span>
                  <span className="font-medium">{r.title}.</span> <span className="text-muted">{r.reason}</span>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {findings.length > 0 && <FindingsList findings={findings} />}
      {!steps.length && !saved.isLoading && !running && (
        <Panel>
          <Empty title="Start an investigation to see evidence">The engine reads this incident's telemetry stream and shows every step it runs.</Empty>
        </Panel>
      )}
    </div>
  );
}

function StepIcon({ status }: { status: InvestigationStep["status"] }) {
  if (status === "completed") return <Check className="h-4 w-4 text-ok" aria-label="completed" />;
  if (status === "running") return <Loader2 className="h-4 w-4 animate-spin text-accent" aria-label="running" />;
  if (status === "failed") return <X className="h-4 w-4 text-sev-critical" aria-label="failed" />;
  if (status === "skipped") return <CircleSlash className="h-4 w-4 text-faint" aria-label="skipped" />;
  return <CircleDashed className="h-4 w-4 text-faint" aria-label="pending" />;
}

function StepList({ steps }: { steps: InvestigationStep[] }) {
  return (
    <Panel title="Investigation steps" actions={<span className="text-[12px] text-muted">{steps.filter((s) => s.status === "completed").length}/{steps.length} completed</span>}>
      <ol className="divide-y divide-line-soft">
        {steps.map((s) => {
          const src = STEP_SOURCE[s.key];
          return (
            <li key={s.key} className={clsx("grid grid-cols-[20px_1fr] gap-x-3 px-4 py-2.5", s.status !== "pending" && "step-in")}>
              <span className="pt-0.5">
                <StepIcon status={s.status} />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className={clsx("text-[13px] font-medium", s.status === "pending" && "text-faint")}>{s.name}</span>
                  {src && <span className={clsx("h-2 w-2 rounded-sm", SOURCE_BG[src])} aria-hidden />}
                  {s.key === "ai" && <Bot className="h-3.5 w-3.5 text-accent" aria-hidden />}
                  {s.status !== "pending" && s.status !== "running" && (
                    <span className="text-[12px] text-faint">
                      {duration(s.durationMs)} · {s.recordsExamined.toLocaleString()} records{s.findingsCount ? ` · ${s.findingsCount} findings` : ""}
                    </span>
                  )}
                </div>
                {s.summary && <p className="mt-0.5 text-[12px] text-muted">{s.summary}</p>}
                {s.sourcesInspected.length > 0 && <p className="mt-0.5 truncate text-[11px] text-faint">inspected: {s.sourcesInspected.join(", ")}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function ReportSummary({ report }: { report: InvestigationReport }) {
  const ai = report.engine === "ai-assisted";
  return (
    <Panel
      title="Findings summary"
      actions={
        <span className={clsx("inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium", ai ? "border-accent/40 text-accent" : "border-line text-muted")}>
          {ai ? <Bot className="h-3.5 w-3.5" aria-hidden /> : <Cpu className="h-3.5 w-3.5" aria-hidden />}
          {ai ? `AI-assisted · ${report.model}` : "Rule-based engine"}
        </span>
      }
    >
      <div className="space-y-3 px-4 py-3 text-[13px] leading-relaxed">
        <p className="max-w-[78ch]">{report.summary}</p>
        <p className="max-w-[78ch] text-muted">
          <span className="font-medium text-fg">Uncertainty. </span>
          {report.uncertainty}
        </p>
        {report.aiNote && <p className="text-[12px] text-faint">{report.aiNote}</p>}
        {report.evaluation && (
          <div className={clsx("flex items-start gap-2 rounded-md border px-3 py-2 text-[12px]", report.evaluation.topMatched ? "border-ok/30 bg-ok/5" : "border-warn/30 bg-warn/5")}>
            {report.evaluation.topMatched ? <ShieldCheck className="mt-px h-4 w-4 shrink-0 text-ok" aria-hidden /> : <Target className="mt-px h-4 w-4 shrink-0 text-warn" aria-hidden />}
            <span>
              <span className="font-medium">Ground-truth check (simulation only): </span>
              the scenario's known root cause is <Mono>{report.evaluation.expectedCategory}</Mono> on <Mono>{report.evaluation.expectedService}</Mono>.{" "}
              {report.evaluation.topMatched ? "The top-ranked hypothesis matches it." : report.evaluation.rankOfTruth ? `It was ranked #${report.evaluation.rankOfTruth}.` : "It was not in the ranked list."} The engine never sees this label.
            </span>
          </div>
        )}
      </div>
    </Panel>
  );
}

function Hypotheses({ hypotheses, findings }: { hypotheses: Hypothesis[]; findings: Finding[] }) {
  const byId = useMemo(() => new Map(findings.map((f) => [f.id, f])), [findings]);
  const [open, setOpen] = useState<string | null>(hypotheses[0]?.id ?? null);
  return (
    <Panel title="Root-cause hypotheses" actions={<span className="text-[12px] text-muted">ranked by evidence weight</span>}>
      <ol className="divide-y divide-line-soft">
        {hypotheses.map((h) => {
          const expanded = open === h.id;
          return (
            <li key={h.id}>
              <button className="grid w-full grid-cols-[28px_1fr] gap-x-3 px-4 py-3 text-left hover:bg-raised/50 sm:grid-cols-[28px_1fr_auto]" onClick={() => setOpen(expanded ? null : h.id)} aria-expanded={expanded}>
                <span className={clsx("flex h-6 w-6 items-center justify-center rounded text-[12px] font-semibold", h.rank === 1 ? "bg-accent text-ink" : "bg-raised text-muted")}>{h.rank}</span>
                <span className="min-w-0">
                  <span className="block text-[14px] font-medium leading-snug">{h.title}</span>
                  <span className="mt-0.5 block text-[12px] text-muted">
                    {CATEGORY_LABEL[h.category]} · {h.supportingEvidence.length} supporting · {h.contradictoryEvidence.length} contradicting · rule score {h.ruleScore}
                  </span>
                </span>
                <span className="col-start-2 mt-2 sm:col-start-3 sm:mt-0">
                  <ConfidenceBar value={h.confidence} ai={h.aiAdjustment} />
                  <span className="mt-0.5 block text-right text-[11px] text-faint">{h.confidenceLabel} confidence</span>
                </span>
              </button>
              {expanded && (
                <div className="space-y-4 px-4 pb-4 sm:pl-[60px]">
                  <p className="max-w-[78ch] text-[13px] leading-relaxed text-fg/90">{h.explanation}</p>
                  {h.aiRationale && (
                    <p className="flex max-w-[78ch] gap-2 rounded-md border border-accent/25 bg-accent/5 px-3 py-2 text-[12px] text-fg/90">
                      <Bot className="mt-px h-4 w-4 shrink-0 text-accent" aria-hidden />
                      <span>
                        <span className="font-medium">AI review ({h.aiAdjustment && h.aiAdjustment > 0 ? "+" : ""}{Math.round((h.aiAdjustment ?? 0) * 100)} pts): </span>
                        {h.aiRationale}
                      </span>
                    </p>
                  )}
                  <EvidenceGroup title="Supporting evidence" refs={h.supportingEvidence} byId={byId} tone="support" />
                  {h.contradictoryEvidence.length > 0 && <EvidenceGroup title="Contradicting evidence" refs={h.contradictoryEvidence} byId={byId} tone="contra" />}
                  <div className="grid gap-4 md:grid-cols-2">
                    <div>
                      <h4 className="mb-1.5 text-[12px] font-medium text-muted">Recommended investigation steps</h4>
                      <ol className="list-decimal space-y-1 pl-4 text-[13px] marker:text-faint">
                        {h.nextSteps.map((s) => (
                          <li key={s}>{s}</li>
                        ))}
                      </ol>
                    </div>
                    <div>
                      <h4 className="mb-1.5 text-[12px] font-medium text-muted">Affected services</h4>
                      <p className="flex flex-wrap gap-1.5">
                        {h.affectedServices.map((s, i) => (
                          <span key={s} className={clsx("rounded border px-1.5 py-0.5 text-[12px]", i === 0 ? "border-sev-critical/40 text-sev-critical" : "border-line text-muted")}>
                            {s}
                          </span>
                        ))}
                      </p>
                      {h.relatedEventIds.length > 0 && (
                        <>
                          <h4 className="mb-1 mt-3 text-[12px] font-medium text-muted">Related events</h4>
                          <p className="flex flex-wrap gap-1">{h.relatedEventIds.map((id) => <Mono key={id} className="rounded bg-raised px-1.5 py-0.5 text-[11px] text-muted">{id}</Mono>)}</p>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function EvidenceGroup({ title, refs, byId, tone }: { title: string; refs: Hypothesis["supportingEvidence"]; byId: Map<string, Finding>; tone: "support" | "contra" }) {
  return (
    <div>
      <h4 className={clsx("mb-1.5 text-[12px] font-medium", tone === "support" ? "text-muted" : "text-warn")}>{title}</h4>
      <ul className="space-y-1.5">
        {refs.map((r) => {
          const f = byId.get(r.findingId);
          return (
            <li key={r.findingId} className={clsx("rounded-md border px-3 py-2", tone === "support" ? "border-line-soft bg-ink/40" : "border-warn/25 bg-warn/5")}>
              <div className="flex flex-wrap items-center gap-2">
                {f && <SourceChip source={f.source} />}
                <Mono className="text-[11px] text-faint">{r.findingId}</Mono>
                <span className="text-[13px]">{r.reason}</span>
                <span className="ml-auto text-[11px] tabular-nums text-faint">weight {r.weight}</span>
              </div>
              {f && <p className="mt-1 text-[12px] text-muted">{f.title}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const LANES: FindingSource[] = ["logs", "metrics", "traces", "deployments", "topology"];

/** The correlated evidence timeline: one lane per telemetry source, aligned on a shared time axis. */
function EvidenceTimeline({ events, window }: { events: CorrelatedEvent[]; window: InvestigationReport["window"] }) {
  const [hover, setHover] = useState<CorrelatedEvent | null>(null);
  // Zoom to the events themselves (plus a small margin) so clustered markers stay readable.
  const lo = Math.min(...events.map((e) => e.ts), window.onset ?? Infinity);
  const hi = Math.max(...events.map((e) => e.ts));
  const margin = Math.max((hi - lo) * 0.06, 60_000);
  const from = lo - margin;
  const to = hi + margin;
  const x = (ts: number) => ((ts - from) / Math.max(to - from, 1)) * 100;
  const ticks = Array.from({ length: 5 }, (_, i) => from + ((to - from) * i) / 4);
  return (
    <Panel title="Correlated timeline" actions={<span className="text-[12px] text-muted">{events.length} events across sources</span>}>
      <div className="px-4 pb-3 pt-5">
        <div className="relative">
          {window.onset && (
            <div className="absolute bottom-5 top-0 z-10 border-l border-dashed border-sev-critical/70" style={{ left: `calc(84px + (100% - 84px) * ${x(window.onset) / 100})` }}>
              <span className="absolute -top-3.5 left-1 text-[10px] text-sev-critical">onset</span>
            </div>
          )}
          {LANES.map((lane) => (
            <div key={lane} className="grid h-7 grid-cols-[84px_1fr] items-center">
              <span className="flex items-center gap-1.5 text-[12px] text-muted">
                <span className={clsx("h-2 w-2 rounded-sm", SOURCE_BG[lane])} aria-hidden />
                {lane === "deployments" ? "deploys" : lane}
              </span>
              <div className="relative h-full border-b border-line-soft">
                {events
                  .filter((e) => e.source === lane)
                  .map((e) => (
                    <button
                      key={e.id}
                      className={clsx("absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface transition-transform hover:scale-125 focus-visible:scale-125", SOURCE_BG[lane], hover?.id === e.id && "scale-125")}
                      style={{ left: `${x(e.ts)}%` }}
                      onMouseEnter={() => setHover(e)}
                      onFocus={() => setHover(e)}
                      onMouseLeave={() => setHover(null)}
                      aria-label={`${clock(e.ts)} ${e.service}: ${e.label}`}
                    />
                  ))}
              </div>
            </div>
          ))}
          <div className="grid grid-cols-[84px_1fr]">
            <span />
            <div className="relative h-5 text-[10px] text-faint">
              {ticks.map((t, i) => (
                <span key={t} className="absolute top-1" style={{ left: `${(i / 4) * 100}%`, transform: i === 0 ? "none" : i === 4 ? "translateX(-100%)" : "translateX(-50%)" }}>
                  {clock(t).slice(0, 5)}
                </span>
              ))}
            </div>
          </div>
        </div>
        <p className="mt-1 min-h-[20px] text-[12px] text-muted" aria-live="polite">
          {hover ? (
            <>
              <Mono className="text-faint">{clock(hover.ts)}</Mono> <span className="text-fg">{hover.service}</span> — {hover.label}
            </>
          ) : (
            "Hover a marker to read the event. The dashed line is the first unhealthy change."
          )}
        </p>
        <details className="mt-2">
          <summary className="cursor-pointer text-[12px] text-accent">Show as list</summary>
          <ol className="mt-2 space-y-1">
            {events.map((e) => (
              <li key={e.id} className="grid grid-cols-[64px_84px_1fr] gap-2 text-[12px]">
                <Mono className="text-faint">{clock(e.ts)}</Mono>
                <span className="flex items-center gap-1.5 text-muted"><span className={clsx("h-2 w-2 rounded-sm", SOURCE_BG[e.source])} aria-hidden />{e.source}</span>
                <span className="text-fg/90">{e.label}</span>
              </li>
            ))}
          </ol>
        </details>
      </div>
    </Panel>
  );
}

function FindingsList({ findings }: { findings: Finding[] }) {
  const [source, setSource] = useState<FindingSource | "">("");
  const shown = source ? findings.filter((f) => f.source === source) : findings;
  return (
    <Panel
      title={`All findings (${findings.length})`}
      actions={
        <div className="flex flex-wrap gap-1">
          {(["", ...LANES] as const).map((s) => (
            <button key={s || "all"} onClick={() => setSource(s)} className={clsx("rounded px-2 py-0.5 text-[12px]", source === s ? "bg-raised text-fg" : "text-muted hover:text-fg")}>
              {s || "all"}
            </button>
          ))}
        </div>
      }
    >
      <ul className="max-h-[420px] divide-y divide-line-soft overflow-auto">
        {shown.map((f) => (
          <li key={f.id} className="px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <SourceChip source={f.source} />
              <Mono className="text-[11px] text-faint">{f.id}</Mono>
              <span className="text-[13px]">{f.title}</span>
            </div>
            <p className="mt-0.5 text-[12px] text-muted">{f.detail}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
