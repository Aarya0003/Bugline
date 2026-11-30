import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { MetricSeries, Severity } from "@shared/types";
import { clock, num } from "../lib/format";
import { SEV_LABEL } from "./ui";

const AXIS = { stroke: "#5d6778", fontSize: 11, tickLine: false, axisLine: false } as const;
const GRID = "#202833";

function ChartTooltip({ active, payload, label, unit, labelFmt }: { active?: boolean; payload?: { name?: string; value?: number; color?: string }[]; label?: number | string; unit?: string; labelFmt?: (l: number | string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-line bg-raised px-2.5 py-1.5 text-[12px] shadow-xl shadow-black/40">
      <p className="text-muted">{labelFmt && label !== undefined ? labelFmt(label) : label}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-1.5 text-fg">
          <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} aria-hidden />
          {p.name}: <span className="font-semibold tabular-nums">{num(p.value ?? null, 2)}{unit ? ` ${unit}` : ""}</span>
        </p>
      ))}
    </div>
  );
}

/** One metric series, 2px line, with the incident onset and detection marked. */
export function MetricChart({ series, onset, detectedAt, height = 150, color = "#e76624" }: { series: MetricSeries; onset?: number | null; detectedAt?: number | null; height?: number; color?: string }) {
  const data = series.points.map((v, i) => ({ ts: series.startTs + i * series.stepMs, v }));
  const unit = series.unit === "%" ? "%" : series.unit;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(t) => clock(t).slice(0, 5)} {...AXIS} minTickGap={40} />
          <YAxis {...AXIS} width={44} tickFormatter={(v) => num(v, 0)} />
          {onset && <ReferenceLine x={onset} stroke="#ff6b6b" strokeDasharray="3 3" label={{ value: "onset", position: "insideTopLeft", fill: "#ff6b6b", fontSize: 10 }} />}
          {detectedAt && <ReferenceLine x={detectedAt} stroke="#8a94a6" strokeDasharray="2 4" label={{ value: "alert", position: "insideTopRight", fill: "#8a94a6", fontSize: 10 }} />}
          <Tooltip content={<ChartTooltip unit={unit} labelFmt={(l) => clock(Number(l))} />} cursor={{ stroke: "#3a4452" }} />
          <Line type="monotone" dataKey="v" name={series.metric} stroke={color} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "#141a22" }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export function Sparkline({ points, color = "#8ea8ff", height = 28 }: { points: number[]; color?: string; height?: number }) {
  if (points.length < 2) return null;
  const max = Math.max(...points);
  const min = Math.min(...points);
  const w = 100;
  const d = points.map((p, i) => `${(i / (points.length - 1)) * w},${height - 2 - ((p - min) / Math.max(max - min, 1e-9)) * (height - 4)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} aria-hidden>
      <polyline points={d} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Incidents opened vs resolved per day (two series → legend + distinct validated hues). */
export function ActivityChart({ data }: { data: { day: string; opened: number; resolved: number }[] }) {
  const fmt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return (
    <div>
      <div className="mb-2 flex gap-4 text-[12px] text-muted" aria-hidden>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#338ced]" />Opened</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-sm bg-[#00a888]" />Resolved</span>
      </div>
      <div className="h-[170px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -24 }} barGap={2} barCategoryGap="28%">
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="day" tickFormatter={fmt} {...AXIS} minTickGap={16} />
            <YAxis allowDecimals={false} {...AXIS} />
            <Tooltip content={<ChartTooltip labelFmt={(l) => fmt(String(l))} />} cursor={{ fill: "#1c232d" }} />
            <Bar dataKey="opened" name="Opened" fill="#338ced" radius={[4, 4, 0, 0]} isAnimationActive={false} />
            <Bar dataKey="resolved" name="Resolved" fill="#00a888" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <caption>Incidents opened and resolved per day</caption>
        <thead><tr><th>Day</th><th>Opened</th><th>Resolved</th></tr></thead>
        <tbody>{data.map((d) => <tr key={d.day}><td>{d.day}</td><td>{d.opened}</td><td>{d.resolved}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

const SEV_COLOR: Record<Severity, string> = { critical: "var(--color-sev-critical)", high: "var(--color-sev-high)", medium: "var(--color-sev-medium)", low: "var(--color-sev-low)" };

/** Severity distribution as labelled horizontal bars (labels carry identity, not color alone). */
export function SeverityBars({ counts }: { counts: Record<Severity, number> }) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const max = Math.max(...Object.values(counts), 1);
  return (
    <ul className="space-y-2.5">
      {(Object.keys(SEV_LABEL) as Severity[]).map((s) => (
        <li key={s} className="grid grid-cols-[104px_1fr_64px] items-center gap-3 text-[12px]">
          <span className="text-muted">{SEV_LABEL[s]}</span>
          <span className="h-2 overflow-hidden rounded-full bg-raised">
            <span className="block h-full rounded-full" style={{ width: `${(counts[s] / max) * 100}%`, background: SEV_COLOR[s] }} />
          </span>
          <span className="text-right tabular-nums text-fg">
            {counts[s]} <span className="text-faint">{Math.round((counts[s] / total) * 100)}%</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
