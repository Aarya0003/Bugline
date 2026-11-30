import type { WorkingState } from "./context";
import { nextFindingId } from "./context";
import { minutes, round } from "./stats";

const LOOKBACK_MS = 120 * 60_000;

/** Temporal proximity score: the closer a change lands before the first anomaly, the more suspicious it is. */
export function proximityStrength(deltaMs: number): number {
  const m = deltaMs / 60_000;
  if (m < 0) return 0.05;
  if (m <= 10) return 1;
  if (m <= 30) return 0.6;
  if (m <= 60) return 0.35;
  return 0.15;
}

export function runDeploymentInvestigator(state: WorkingState) {
  const { input, window } = state;
  const onset = state.onset ?? input.incident.startedAt;
  const candidates = input.deployments.filter((d) => d.ts >= onset - LOOKBACK_MS && d.ts <= window.to).sort((a, b) => a.ts - b.ts);
  let logsChecked = 0;
  for (const d of candidates) {
    const delta = onset - d.ts;
    const before = delta >= 0;
    const configMultiplier = d.changeType === "config" ? 0.7 : 1;
    const versionText = d.previousVersion === d.version ? d.version : `${d.previousVersion} → ${d.version}`;
    state.findings.push({
      id: nextFindingId(state, "DEP"),
      source: "deployments",
      service: d.service,
      kind: before ? "deploy_before_onset" : "deploy_after_onset",
      title: `${d.changeType === "config" ? "Config change" : "Deployment"} ${d.service} ${versionText} ${before ? `${minutes(delta)} before` : `${minutes(-delta)} after`} first anomaly`,
      detail: `"${d.commitMessage}" by ${d.author} (commit ${d.commitSha.slice(0, 7)}), status ${d.status}.`,
      ts: d.ts,
      strength: round(proximityStrength(delta) * configMultiplier),
      refs: { deploymentId: d.id },
      data: { deltaMinutes: round(delta / 60_000, 1), version: d.version, previousVersion: d.previousVersion, changeType: d.changeType },
    });
    const serviceUnhealthy = state.anomalies.some((a) => a.service === d.service && a.unhealthy && a.onset >= d.ts);
    const serviceNewErrors = state.logGroups.some((g) => g.service === d.service && g.finding && g.level === "error" && (g.firstSeen ?? 0) >= d.ts);
    if (before && !serviceUnhealthy && !serviceNewErrors) {
      state.findings.push({
        id: nextFindingId(state, "DEP"),
        source: "deployments",
        service: d.service,
        kind: "post_deploy_healthy",
        title: `${d.service} stayed healthy after ${d.changeType === "config" ? "its config change" : d.version}`,
        detail: `No metric anomalies and no new error signatures on ${d.service} after the change at this timestamp.`,
        ts: null,
        strength: 0.9,
        refs: { deploymentId: d.id },
        data: { version: d.version },
      });
    }
    if (d.changeType === "config" || !before) continue;
    // Cross-check logs: do the new error signatures on this service come exclusively from the new version?
    const groups = state.logGroups.filter((g) => g.service === d.service && g.level === "error" && g.baselineCount === 0 && g.incidentCount >= 2);
    for (const g of groups) {
      const total = Object.values(g.versions).reduce((a, b) => a + b, 0);
      logsChecked += total;
      const onNew = g.versions[d.version] ?? 0;
      const share = total ? onNew / total : 0;
      // Must start soon after the rollout: errors appearing long after a deploy are weak evidence of a regression.
      if (share >= 0.8 && g.firstSeen !== null && g.firstSeen >= d.ts && g.firstSeen - d.ts <= 15 * 60_000) {
        state.findings.push({
          id: nextFindingId(state, "DEP"),
          source: "deployments",
          service: d.service,
          kind: "version_correlated_errors",
          title: `${Math.round(share * 100)}% of new ${d.service} errors come from ${d.version}`,
          detail: `Signature "${g.sample.slice(0, 90)}" first appeared ${minutes(g.firstSeen - d.ts)} after ${d.version} rolled out and was never logged by ${d.previousVersion}.`,
          ts: g.firstSeen,
          strength: round(Math.min(1, 0.6 + share * 0.4)),
          refs: { deploymentId: d.id, logIds: g.logIds.slice(0, 4) },
          data: { version: d.version, share: round(share), signature: g.signature },
        });
      }
    }
  }
  return {
    recordsExamined: candidates.length + logsChecked,
    sources: ["deployments", ...(logsChecked ? ["logs:version tags"] : [])],
    summary: candidates.length
      ? `${candidates.length} change(s) within ${LOOKBACK_MS / 60_000} min of onset: ${candidates
          .map((d) => `${d.service}@${d.version} (${minutes(Math.abs(onset - d.ts))} ${onset >= d.ts ? "before" : "after"})`)
          .join(", ")}.`
      : "No deployments or config changes in the lookback window.",
  };
}
