import clsx from "clsx";
import { Database, Layers, Network, Server } from "lucide-react";
import { useMemo, useState } from "react";
import type { HealthState, ServiceDependency, ServiceKind } from "@shared/types";

export interface GraphNode {
  id: string;
  name: string;
  kind: ServiceKind;
  health?: HealthState;
}

const NODE_W = 168;
const NODE_H = 50;
const COL_GAP = 84;
const ROW_GAP = 26;

const ICON: Record<ServiceKind, typeof Server> = { gateway: Network, service: Server, database: Database, cache: Layers };

/** Longest-path layering → left-to-right DAG layout. Deterministic, no layout library needed. */
function layout(nodes: GraphNode[], edges: ServiceDependency[]) {
  const layer: Record<string, number> = {};
  const visit = (id: string, seen = new Set<string>()): number => {
    if (layer[id] !== undefined) return layer[id];
    if (seen.has(id)) return 0;
    seen.add(id);
    const callers = edges.filter((e) => e.target === id).map((e) => e.source);
    layer[id] = callers.length ? Math.max(...callers.map((c) => visit(c, seen) + 1)) : 0;
    return layer[id];
  };
  nodes.forEach((n) => visit(n.id));
  const cols: Record<number, GraphNode[]> = {};
  for (const n of nodes) (cols[layer[n.id]] ??= []).push(n);
  const maxRows = Math.max(...Object.values(cols).map((c) => c.length));
  const height = maxRows * NODE_H + (maxRows - 1) * ROW_GAP;
  const pos: Record<string, { x: number; y: number }> = {};
  for (const [l, col] of Object.entries(cols)) {
    const colH = col.length * NODE_H + (col.length - 1) * ROW_GAP;
    col.forEach((n, i) => (pos[n.id] = { x: Number(l) * (NODE_W + COL_GAP), y: (height - colH) / 2 + i * (NODE_H + ROW_GAP) }));
  }
  const width = (Math.max(...Object.keys(cols).map(Number)) + 1) * NODE_W + Math.max(...Object.keys(cols).map(Number)) * COL_GAP;
  return { pos, width, height };
}

export function ServiceGraph({
  nodes,
  edges,
  affected = [],
  rootCause,
  selected,
  onSelect,
  compact = false,
  fit = false,
}: {
  nodes: GraphNode[];
  edges: ServiceDependency[];
  affected?: string[];
  rootCause?: string | null;
  selected?: string | null;
  onSelect?: (id: string) => void;
  compact?: boolean;
  /** Scale to the container with no minimum width (narrow side rails). */
  fit?: boolean;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const { pos, width, height } = useMemo(() => layout(nodes, edges), [nodes, edges]);
  const focus = hover ?? selected ?? null;
  const pad = 14;
  const affectedSet = new Set(affected);
  if (!nodes.length) return null;
  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`${-pad} ${-pad - 12} ${width + pad * 2} ${height + pad * 2 + 12}`} className={clsx("mx-auto block w-full", fit ? "" : compact ? "min-w-[560px] max-w-[760px]" : "min-w-[680px] max-w-[980px]")} role="group" aria-label="Service dependency graph">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="#4a5462" />
          </marker>
          <marker id="arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="#ff9f5a" />
          </marker>
        </defs>
        {edges.map((e) => {
          const a = pos[e.source];
          const b = pos[e.target];
          if (!a || !b) return null;
          const x1 = a.x + NODE_W;
          const y1 = a.y + NODE_H / 2;
          const x2 = b.x - 2;
          const y2 = b.y + NODE_H / 2;
          const sameCol = Math.abs(a.x - b.x) < 1;
          const d = sameCol ? `M${a.x + NODE_W / 2} ${a.y + NODE_H} L${b.x + NODE_W / 2} ${b.y - 2}` : `M${x1} ${y1} C${x1 + COL_GAP / 2} ${y1}, ${x2 - COL_GAP / 2} ${y2}, ${x2} ${y2}`;
          const hot = affectedSet.has(e.source) && affectedSet.has(e.target);
          const lit = focus && (e.source === focus || e.target === focus);
          return (
            <g key={`${e.source}-${e.target}`}>
              <path d={d} fill="none" stroke={hot ? "#ff9f5a" : lit ? "#8ea8ff" : "#3a4452"} strokeWidth={hot || lit ? 1.8 : 1.2} strokeOpacity={focus && !lit ? 0.35 : 1} markerEnd={`url(#${hot ? "arrow-hot" : "arrow"})`} />
              {!compact && lit && (
                <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 5} textAnchor="middle" fontSize="10" fill="#8a94a6">
                  {e.protocol}
                </text>
              )}
            </g>
          );
        })}
        {nodes.map((n) => {
          const p = pos[n.id];
          const Icon = ICON[n.kind];
          const isRoot = rootCause === n.id;
          const isAffected = affectedSet.has(n.id);
          const dim = focus && focus !== n.id && !edges.some((e) => (e.source === focus && e.target === n.id) || (e.target === focus && e.source === n.id));
          const healthColor = n.health === "down" ? "#ff6b6b" : n.health === "degraded" ? "#f2b45c" : "#4fd18b";
          return (
            <g
              key={n.id}
              transform={`translate(${p.x} ${p.y})`}
              opacity={dim ? 0.45 : 1}
              className={onSelect ? "cursor-pointer" : undefined}
              onMouseEnter={() => setHover(n.id)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onSelect?.(n.id)}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onSelect?.(n.id)}
              tabIndex={onSelect ? 0 : -1}
              role={onSelect ? "button" : undefined}
              aria-label={`${n.name}${n.health ? `, ${n.health}` : ""}${isRoot ? ", suspected root cause" : isAffected ? ", affected" : ""}`}
            >
              {isRoot && <rect x={-4} y={-4} width={NODE_W + 8} height={NODE_H + 8} rx={10} fill="none" stroke="#ff6b6b" strokeWidth={1.5} strokeDasharray="4 3" />}
              <rect width={NODE_W} height={NODE_H} rx={7} fill={selected === n.id ? "#232b37" : "#1c232d"} stroke={isRoot ? "#ff6b6b" : isAffected ? "#ff9f5a" : selected === n.id ? "#8ea8ff" : "#29313d"} strokeWidth={isRoot || isAffected || selected === n.id ? 1.5 : 1} />
              <foreignObject x={10} y={9} width={20} height={20}>
                <Icon className="h-4 w-4 text-muted" aria-hidden />
              </foreignObject>
              <text x={34} y={22} fontSize="12.5" fontWeight={600} fill="#e4e8ee">
                {n.id}
              </text>
              <text x={34} y={38} fontSize="10.5" fill="#8a94a6">
                {isRoot ? "suspected root cause" : isAffected ? "affected" : n.kind}
              </text>
              {n.health && <circle cx={NODE_W - 13} cy={13} r={4} fill={healthColor} />}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
