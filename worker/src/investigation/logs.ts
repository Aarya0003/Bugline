import type { LogEntry } from "../../../shared/types";
import type { LogGroup, WorkingState } from "./context";
import { nextFindingId } from "./context";
import { clamp, logSignature, round } from "./stats";

const TAG_RULES: [tag: string, re: RegExp][] = [
  ["slow_query", /duration: \d+ ms\s+statement:/i],
  ["connection_exhaustion", /remaining connection slots|pool exhausted|acquiring connection/i],
  ["connection_refused", /ECONNREFUSED|connection refused/i],
  ["memory_pressure", /OOM|maxmemory|out of memory/i],
  ["exception", /TypeError|ReferenceError|Exception|NullPointer|panic:/],
  ["timeout", /timeout|timed out/i],
  ["upstream_5xx", /responded 5\d\d|returned 5\d\d|status=5\d\d/i],
  ["restart", /restarting|Ready to accept connections|killed/i],
];

const PORT_HINTS: [RegExp, string][] = [
  [/:6379\b|\bredis\b/i, "redis-cache"],
  [/:5432\b|\bpostgres/i, "postgres-primary"],
];

function peersOf(log: LogEntry, serviceIds: string[]): string[] {
  const peers = new Set<string>();
  const attrPeer = log.attrs?.peer;
  if (typeof attrPeer === "string") peers.add(attrPeer);
  for (const id of serviceIds) if (id !== log.service && log.message.includes(id)) peers.add(id);
  for (const [re, id] of PORT_HINTS) if (id !== log.service && re.test(log.message)) peers.add(id);
  return [...peers];
}

export function runLogInvestigator(state: WorkingState) {
  const { window } = state;
  const serviceIds = state.input.services.map((s) => s.id);
  const inWindow = state.input.logs.filter((l) => l.ts >= window.from && l.ts <= window.to);
  const groups = new Map<string, LogGroup>();
  for (const log of inWindow) {
    if (log.level !== "warn" && log.level !== "error") continue;
    const signature = logSignature(log.message);
    const key = `${log.service}|${log.level}|${signature}`;
    let g = groups.get(key);
    if (!g) {
      g = { service: log.service, level: log.level, signature, sample: log.message.split("\n")[0], baselineCount: 0, incidentCount: 0, firstSeen: null, versions: {}, peers: [], tags: [], logIds: [], finding: null };
      g.tags = TAG_RULES.filter(([, re]) => re.test(log.message)).map(([t]) => t);
      groups.set(key, g);
    }
    if (log.ts < window.baselineEnd) g.baselineCount++;
    else {
      g.incidentCount++;
      if (g.firstSeen === null || log.ts < g.firstSeen) g.firstSeen = log.ts;
      if (g.logIds.length < 6) g.logIds.push(log.id);
      const v = typeof log.attrs?.version === "string" ? (log.attrs.version as string) : "unknown";
      g.versions[v] = (g.versions[v] ?? 0) + 1;
      for (const p of peersOf(log, serviceIds)) if (!g.peers.includes(p)) g.peers.push(p);
    }
  }
  const baselineSpan = Math.max(1, window.baselineEnd - window.from);
  const incidentSpan = Math.max(1, window.to - window.baselineEnd);
  for (const g of groups.values()) {
    state.logGroups.push(g);
    if (g.incidentCount < 2) continue;
    const isNew = g.baselineCount === 0 && g.incidentCount >= 2;
    const baseRate = g.baselineCount / baselineSpan;
    const incRate = g.incidentCount / incidentSpan;
    const burst = !isNew && incRate >= 5 * baseRate;
    if (!isNew && !burst) continue;
    const id = nextFindingId(state, "LOG");
    const versions = Object.entries(g.versions).sort((a, b) => b[1] - a[1]);
    g.finding = {
      id,
      source: "logs",
      service: g.service,
      kind: isNew ? "new_error_signature" : "error_burst",
      title: `${isNew ? "New" : "Bursting"} ${g.level} signature in ${g.service} (${g.incidentCount}×): ${g.sample.length > 110 ? g.sample.slice(0, 107) + "…" : g.sample}`,
      detail: isNew
        ? `Signature never seen in the baseline window; ${g.incidentCount} occurrences after the incident started.${g.peers.length ? ` References: ${g.peers.join(", ")}.` : ""}${versions.length ? ` Emitted by version(s): ${versions.map(([v, n]) => `${v} (${n})`).join(", ")}.` : ""}`
        : `Rate increased ${round(incRate / Math.max(baseRate, 1e-12), 1)}× vs baseline (${g.baselineCount} → ${g.incidentCount}).`,
      ts: g.firstSeen,
      strength: round(clamp((g.level === "error" ? 0.5 : 0.35) + g.incidentCount / 60, 0.3, 1)),
      refs: { logIds: g.logIds },
      data: { signature: g.signature, sample: g.sample, level: g.level, count: g.incidentCount, baselineCount: g.baselineCount, peers: g.peers, tags: g.tags, versions: g.versions },
    };
    state.findings.push(g.finding);
  }
  const flagged = state.logGroups.filter((g) => g.finding);
  return {
    recordsExamined: inWindow.length,
    sources: [...new Set(inWindow.map((l) => `logs:${l.service}`))],
    summary: flagged.length
      ? `${inWindow.length} log lines scanned, ${groups.size} warn/error signatures; ${flagged.length} new or bursting (${[...new Set(flagged.map((g) => g.service))].join(", ")}).`
      : `${inWindow.length} log lines scanned; no new or bursting warn/error signatures.`,
  };
}
