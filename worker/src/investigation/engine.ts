import type { GroundTruthEvaluation, Hypothesis, InvestigationEvent, InvestigationReport, InvestigationStep, StepKey } from "../../../shared/types";
import type { GroundTruth } from "../simulation/scenarios";
import { applyAdjustments, runAiAnalyst, type AiAssessment, type AiRunner } from "./ai";
import { computeWindow, type InvestigationInput, type WorkingState } from "./context";
import { runCorrelator } from "./correlate";
import { runDeploymentInvestigator } from "./deployments";
import { runLogInvestigator } from "./logs";
import { runMetricsInvestigator } from "./metrics";
import { proposeRemediations } from "./remediation";
import { synthesize } from "./synthesize";
import { runTopologyInvestigator } from "./topology";
import { runTraceInvestigator } from "./traces";

export const STEP_DEFS: { key: StepKey; name: string }[] = [
  { key: "context", name: "Retrieve incident context" },
  { key: "metrics", name: "Metrics Investigator" },
  { key: "logs", name: "Log Investigator" },
  { key: "traces", name: "Trace Investigator" },
  { key: "deployments", name: "Deployment Investigator" },
  { key: "topology", name: "Dependency Investigator" },
  { key: "correlate", name: "Event Correlator" },
  { key: "synthesize", name: "Root Cause Synthesizer" },
  { key: "ai", name: "AI Analyst (Workers AI)" },
  { key: "remediation", name: "Remediation Planner" },
];

export interface EngineOptions {
  investigationId: string;
  incidentId: string;
  loadInput: () => Promise<InvestigationInput>;
  ai?: AiRunner | null;
  aiModel?: string | null;
  /** When AI is not used, a human-readable reason (shown in the report). */
  aiUnavailableReason?: string | null;
  groundTruth?: GroundTruth | null;
  onEvent?: (e: InvestigationEvent) => void | Promise<void>;
  now?: () => number;
}

interface StepResult {
  recordsExamined: number;
  sources: string[];
  summary: string;
}

export async function investigate(opts: EngineOptions): Promise<InvestigationReport> {
  const now = opts.now ?? Date.now;
  const emit = async (e: InvestigationEvent) => {
    if (opts.onEvent) await opts.onEvent(e);
  };
  const steps: InvestigationStep[] = STEP_DEFS.map((d) => ({ key: d.key, name: d.name, status: "pending", startedAt: null, durationMs: null, sourcesInspected: [], recordsExamined: 0, findingsCount: 0, summary: "" }));
  const report: InvestigationReport = {
    id: opts.investigationId,
    incidentId: opts.incidentId,
    status: "running",
    engine: "rule-based",
    model: null,
    aiNote: null,
    startedAt: now(),
    completedAt: null,
    window: { from: 0, to: 0, onset: null },
    steps,
    findings: [],
    correlatedEvents: [],
    hypotheses: [],
    summary: "",
    uncertainty: "",
    ruledOut: [],
    remediations: [],
    evaluation: null,
    error: null,
  };
  await emit({ type: "started", investigationId: report.id, steps: steps.map((s) => ({ ...s })) });

  let state!: WorkingState;
  const run = async (key: StepKey, fn: () => Promise<StepResult | null> | StepResult | null) => {
    const step = steps.find((s) => s.key === key)!;
    const before = state ? state.findings.length : 0;
    step.status = "running";
    step.startedAt = now();
    const t0 = typeof performance !== "undefined" ? performance.now() : now();
    await emit({ type: "step", step: { ...step } });
    try {
      const r = await fn();
      const t1 = typeof performance !== "undefined" ? performance.now() : now();
      step.durationMs = Math.round((t1 - t0) * 100) / 100;
      if (r === null) {
        step.status = "skipped";
      } else {
        step.status = "completed";
        step.recordsExamined = r.recordsExamined;
        step.sourcesInspected = r.sources;
        step.summary = r.summary;
      }
      if (state) {
        const added = state.findings.slice(before);
        step.findingsCount = added.length;
        for (const f of added) await emit({ type: "finding", finding: f });
      }
    } catch (err) {
      step.status = "failed";
      step.summary = err instanceof Error ? err.message : String(err);
      step.durationMs = Math.round(((typeof performance !== "undefined" ? performance.now() : now()) - t0) * 100) / 100;
      await emit({ type: "step", step: { ...step } });
      throw err;
    }
    await emit({ type: "step", step: { ...step } });
  };

  try {
    await run("context", async () => {
      const input = await opts.loadInput();
      const window = computeWindow(input.incident);
      state = { input, window, findings: [], anomalies: [], logGroups: [], traceStats: null, onset: null, anomalousServices: new Set(), rootCandidates: new Set(), explainedBy: {}, counters: {} };
      report.window = { from: window.from, to: window.to, onset: null };
      return {
        recordsExamined: input.logs.length + input.series.length + input.spans.length + input.deployments.length,
        sources: ["incident", "services", "dependencies", "logs", "metrics", "traces", "deployments"],
        summary: `Loaded ${input.logs.length} log lines, ${input.series.length} metric series, ${input.spans.length} spans and ${input.deployments.length} deployment events for ${input.services.length} services; analysis window is ${Math.round((window.to - window.from) / 60_000)} min.`,
      };
    });
    await run("metrics", () => runMetricsInvestigator(state));
    report.window.onset = state.onset;
    await run("logs", () => runLogInvestigator(state));
    await run("traces", () => runTraceInvestigator(state));
    await run("deployments", () => runDeploymentInvestigator(state));
    await run("topology", () => runTopologyInvestigator(state));
    await run("correlate", () => {
      const r = runCorrelator(state);
      report.correlatedEvents = r.events;
      return { recordsExamined: r.recordsExamined, sources: ["findings", "alerts"], summary: r.summary };
    });
    let hypotheses: Hypothesis[] = [];
    await run("synthesize", () => {
      const r = synthesize(state);
      hypotheses = r.hypotheses;
      report.ruledOut = r.ruledOut;
      return {
        recordsExamined: state.findings.length,
        sources: ["findings"],
        summary: hypotheses.length
          ? `${hypotheses.length} evidence-backed hypotheses; ${r.ruledOut.length} alternative(s) ruled out. Top: ${hypotheses[0].title} (${Math.round(hypotheses[0].confidence * 100)}%).`
          : "No hypothesis met the evidence threshold.",
      };
    });
    await emit({ type: "hypotheses", hypotheses });

    let assessment: AiAssessment | null = null;
    await run("ai", async () => {
      if (!opts.ai || !opts.aiModel) {
        report.aiNote = opts.aiUnavailableReason ?? "Workers AI binding not available.";
        return null;
      }
      if (!hypotheses.length) {
        report.aiNote = "Skipped: no hypotheses to review.";
        return null;
      }
      try {
        assessment = await runAiAnalyst(opts.ai, opts.aiModel, state.input.incident.title, state.findings, hypotheses);
      } catch (err) {
        report.aiNote = `Workers AI call failed (${err instanceof Error ? err.message : String(err)}); showing rule-based results only.`;
        return { recordsExamined: 0, sources: [`workers-ai:${opts.aiModel}`], summary: report.aiNote };
      }
      const a = assessment as AiAssessment;
      hypotheses = applyAdjustments(hypotheses, a);
      report.engine = "ai-assisted";
      report.model = opts.aiModel;
      report.aiNote = `Workers AI (${opts.aiModel}) reviewed ${state.findings.length} findings and ${hypotheses.length} hypotheses; confidence adjustments bounded to ±0.15${a.droppedCitations ? `; ${a.droppedCitations} citation(s) to unknown evidence were discarded` : ""}.`;
      return { recordsExamined: state.findings.length, sources: [`workers-ai:${opts.aiModel}`], summary: `AI review applied ${a.adjustments.filter((x) => x.adjustment !== 0).length} bounded confidence adjustment(s).` };
    });

    await run("remediation", () => {
      report.remediations = proposeRemediations(hypotheses, state.findings);
      return { recordsExamined: hypotheses.length, sources: ["hypotheses"], summary: `${report.remediations.length} remediation proposal(s); all require human approval and are simulated.` };
    });

    report.findings = state.findings;
    report.hypotheses = hypotheses;
    const ai = assessment as AiAssessment | null;
    report.summary = ai?.summary || ruleSummary(hypotheses, state);
    report.uncertainty = ai?.uncertainty || ruleUncertainty(hypotheses, report.ruledOut.length);
    if (ai?.nextSteps.length && hypotheses[0]) hypotheses[0].nextSteps = [...new Set([...hypotheses[0].nextSteps, ...ai.nextSteps])].slice(0, 6);
    report.evaluation = evaluate(hypotheses, opts.groundTruth ?? null);
    report.status = "completed";
    report.completedAt = now();
    await emit({ type: "hypotheses", hypotheses });
    await emit({ type: "report", report });
    return report;
  } catch (err) {
    report.status = "failed";
    report.error = err instanceof Error ? err.message : String(err);
    report.completedAt = now();
    if (state) report.findings = state.findings;
    await emit({ type: "error", message: report.error });
    await emit({ type: "report", report });
    return report;
  }
}

function ruleSummary(hypotheses: Hypothesis[], state: WorkingState): string {
  if (!hypotheses.length) return "The rule-based engine could not attribute this incident to a single cause with the available telemetry.";
  const [top, second] = hypotheses;
  const impacted = top.affectedServices.filter((s) => s !== top.service);
  return `Most likely root cause: ${top.title} (${Math.round(top.confidence * 100)}% confidence, ${top.supportingEvidence.length} supporting findings). ${top.supportingEvidence
    .slice(0, 2)
    .map((e) => `${e.reason} [${e.findingId}]`)
    .join(" ")}${impacted.length ? ` Impact spread to ${impacted.join(", ")}.` : ""}${second ? ` Next most likely: ${second.title} (${Math.round(second.confidence * 100)}%).` : ""} ${state.anomalousServices.size} service(s) were unhealthy in the analysis window.`;
}

function ruleUncertainty(hypotheses: Hypothesis[], ruledOut: number): string {
  if (!hypotheses.length) return "No hypothesis met the evidence threshold; more telemetry (e.g. host metrics or upstream provider status) is needed.";
  const [top, second] = hypotheses;
  const parts: string[] = [];
  if (second) parts.push(`The margin between the top two hypotheses is ${Math.round((top.confidence - second.confidence) * 100)} points.`);
  if (top.contradictoryEvidence.length) parts.push(`The top hypothesis has ${top.contradictoryEvidence.length} contradicting finding(s).`);
  else parts.push("No contradicting evidence was found for the top hypothesis.");
  parts.push(`${ruledOut} alternative explanation(s) were checked and ruled out.`);
  parts.push("Confidence is derived from weighted evidence (simulated telemetry); it is not a calibrated probability. Confirm with the suggested next steps before acting.");
  return parts.join(" ");
}

function evaluate(hypotheses: Hypothesis[], gt: GroundTruth | null): GroundTruthEvaluation | null {
  if (!gt) return null;
  const idx = hypotheses.findIndex((h) => h.category === gt.category && h.service === gt.service);
  return { scenario: gt.scenario, expectedCategory: gt.category, expectedService: gt.service, topMatched: idx === 0, rankOfTruth: idx >= 0 ? idx + 1 : null };
}
