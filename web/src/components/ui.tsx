import clsx from "clsx";
import { AlertTriangle, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import type { FindingSource, HealthState, IncidentStatus, Severity } from "@shared/types";

export const SEV_LABEL: Record<Severity, string> = { critical: "SEV1 · Critical", high: "SEV2 · High", medium: "SEV3 · Medium", low: "SEV4 · Low" };
export const SEV_SHORT: Record<Severity, string> = { critical: "SEV1", high: "SEV2", medium: "SEV3", low: "SEV4" };
const SEV_CLASS: Record<Severity, string> = {
  critical: "text-sev-critical bg-sev-critical/12 border-sev-critical/35",
  high: "text-sev-high bg-sev-high/12 border-sev-high/35",
  medium: "text-sev-medium bg-sev-medium/10 border-sev-medium/30",
  low: "text-sev-low bg-sev-low/10 border-sev-low/30",
};

export function SeverityBadge({ severity, long = false }: { severity: Severity; long?: boolean }) {
  return <span className={clsx("inline-flex h-5 shrink-0 items-center rounded border px-1.5 text-[11px] font-semibold", SEV_CLASS[severity])}>{long ? SEV_LABEL[severity] : SEV_SHORT[severity]}</span>;
}

const STATUS_CLASS: Record<IncidentStatus, string> = {
  open: "text-sev-critical",
  investigating: "text-warn",
  identified: "text-accent",
  mitigated: "text-src-traces",
  resolved: "text-ok",
};
export function StatusBadge({ status }: { status: IncidentStatus }) {
  return (
    <span className={clsx("inline-flex items-center gap-1.5 text-[12px] font-medium capitalize", STATUS_CLASS[status])}>
      <span className={clsx("h-1.5 w-1.5 rounded-full bg-current", status === "open" && "pulse-bad")} aria-hidden />
      {status}
    </span>
  );
}

export function HealthDot({ health, className }: { health: HealthState; className?: string }) {
  return <span role="img" aria-label={health} className={clsx("inline-block h-2 w-2 shrink-0 rounded-full", health === "healthy" ? "bg-ok" : health === "degraded" ? "bg-warn" : "bg-bad pulse-bad", className)} />;
}

export const SOURCE_LABEL: Record<FindingSource, string> = { logs: "Logs", metrics: "Metrics", traces: "Traces", deployments: "Deploys", topology: "Topology" };
export const SOURCE_TEXT: Record<FindingSource, string> = {
  logs: "text-src-logs",
  metrics: "text-src-metrics",
  traces: "text-src-traces",
  deployments: "text-src-deployments",
  topology: "text-src-topology",
};
export const SOURCE_BG: Record<FindingSource, string> = {
  logs: "bg-src-logs",
  metrics: "bg-src-metrics",
  traces: "bg-src-traces",
  deployments: "bg-src-deployments",
  topology: "bg-src-topology",
};
export function SourceChip({ source, children }: { source: FindingSource; children?: ReactNode }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded border border-line bg-ink/60 px-1.5 text-[11px] font-medium text-fg">
      <span className={clsx("h-2 w-2 rounded-sm", SOURCE_BG[source])} aria-hidden />
      {children ?? SOURCE_LABEL[source]}
    </span>
  );
}

export function Panel({ title, actions, children, className, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={clsx("panel min-w-0", className)}>
      {(title || actions) && (
        <header className="panel-head">
          {title && <h2 className="panel-title">{title}</h2>}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 p-6 text-muted" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}…
    </div>
  );
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="flex items-start gap-2 p-4 text-[13px] text-sev-critical" role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>
        <p>{error instanceof Error ? error.message : "Something went wrong while loading this view."}</p>
        {retry && (
          <button className="mt-1 text-accent underline-offset-2 hover:underline" onClick={retry}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-10 text-center">
      <p className="font-medium text-fg">{title}</p>
      {children && <div className="mt-1 text-[13px] text-muted">{children}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { key: T; label: ReactNode; count?: number }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={clsx("flex gap-1 overflow-x-auto border-b border-line", className)}>
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          className={clsx("-mb-px flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[13px] font-medium transition-colors", value === t.key ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg")}
        >
          {t.label}
          {t.count !== undefined && <span className="rounded bg-raised px-1.5 text-[11px] text-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Select({ value, onChange, options, label, className }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; label: string; className?: string }) {
  return (
    <select aria-label={label} className={clsx("input pr-7", className)} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function ConfidenceBar({ value, ai }: { value: number; ai?: number | null }) {
  const color = value >= 0.65 ? "bg-ok" : value >= 0.35 ? "bg-warn" : "bg-faint";
  return (
    <div className="flex items-center gap-2" title={`Confidence ${Math.round(value * 100)}%${ai ? ` (AI adjustment ${ai > 0 ? "+" : ""}${Math.round(ai * 100)} pts)` : ""}`}>
      <div className="h-1.5 w-20 overflow-hidden rounded-full bg-raised">
        <div className={clsx("h-full rounded-full", color)} style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
      <span className="w-9 text-right text-[12px] font-semibold tabular-nums">{Math.round(value * 100)}%</span>
    </div>
  );
}

export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx("font-mono text-[12px]", className)}>{children}</span>;
}
