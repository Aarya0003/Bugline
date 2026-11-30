import type { Finding, Hypothesis } from "../../../shared/types";
import { clamp, round } from "./stats";

/** Minimal interface over the Workers AI binding so it can be mocked in tests. */
export interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface AiAssessment {
  summary: string;
  uncertainty: string;
  nextSteps: string[];
  adjustments: { hypothesisId: string; adjustment: number; rationale: string; citedFindings: string[] }[];
  droppedCitations: number;
}

export const MAX_AI_ADJUSTMENT = 0.15;

const SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    uncertainty: { type: "string" },
    nextSteps: { type: "array", items: { type: "string" } },
    assessments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          hypothesisId: { type: "string" },
          adjustment: { type: "number" },
          rationale: { type: "string" },
          citedFindings: { type: "array", items: { type: "string" } },
        },
        required: ["hypothesisId", "adjustment", "rationale", "citedFindings"],
      },
    },
  },
  required: ["summary", "uncertainty", "assessments", "nextSteps"],
};

export function buildPrompt(incidentTitle: string, findings: Finding[], hypotheses: Hypothesis[]) {
  const evidence = findings.map((f) => `${f.id} [${f.source}/${f.service}] ${f.title}`).join("\n");
  const hyps = hypotheses
    .map(
      (h) =>
        `${h.id} (${h.category}, service=${h.service}, rule confidence=${Math.round(h.confidence * 100)}%): ${h.title}\n  supports: ${h.supportingEvidence.map((e) => e.findingId).join(", ") || "-"}\n  contradicts: ${h.contradictoryEvidence.map((e) => e.findingId).join(", ") || "-"}`,
    )
    .join("\n");
  const system =
    "You are a senior site-reliability engineer reviewing an automated incident investigation. " +
    "You may ONLY reason from the evidence list provided. Every claim must cite evidence IDs (e.g. F-MET-2). " +
    "Do not invent services, metrics, versions or events. You may adjust each hypothesis confidence by at most ±0.15, with a rationale. " +
    "Never recommend running commands automatically; recommendations are for a human operator. Respond with JSON only.";
  const user = `Incident: ${incidentTitle}\n\nEVIDENCE (id [source/service] description):\n${evidence}\n\nRANKED HYPOTHESES:\n${hyps}\n\nReturn JSON with: summary (3-4 sentences, cite evidence ids), uncertainty (what is still unknown and what would change the conclusion), assessments (one per hypothesis: hypothesisId, adjustment in [-0.15, 0.15], rationale, citedFindings), nextSteps (max 4, for a human).`;
  return { system, user };
}

function extractJson(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (r.response !== undefined) return extractJson(r.response);
    if ("summary" in r || "assessments" in r) return r;
    return null;
  }
  if (typeof raw !== "string") return null;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Validates model output against the evidence: unknown hypothesis ids and evidence ids are discarded. */
export function validateAssessment(raw: unknown, findings: Finding[], hypotheses: Hypothesis[]): AiAssessment | null {
  const obj = extractJson(raw);
  if (!obj || typeof obj.summary !== "string") return null;
  const findingIds = new Set(findings.map((f) => f.id));
  const hypIds = new Set(hypotheses.map((h) => h.id));
  let dropped = 0;
  const adjustments: AiAssessment["adjustments"] = [];
  for (const a of Array.isArray(obj.assessments) ? obj.assessments : []) {
    if (!a || typeof a !== "object") continue;
    const x = a as Record<string, unknown>;
    if (typeof x.hypothesisId !== "string" || !hypIds.has(x.hypothesisId)) continue;
    const cited = (Array.isArray(x.citedFindings) ? x.citedFindings : []).filter((id): id is string => typeof id === "string");
    const valid = cited.filter((id) => findingIds.has(id));
    dropped += cited.length - valid.length;
    const adj = typeof x.adjustment === "number" && Number.isFinite(x.adjustment) ? clamp(x.adjustment, -MAX_AI_ADJUSTMENT, MAX_AI_ADJUSTMENT) : 0;
    // An adjustment without at least one valid citation is not evidence-backed, so it is neutralised.
    adjustments.push({ hypothesisId: x.hypothesisId, adjustment: valid.length ? round(adj) : 0, rationale: String(x.rationale ?? "").slice(0, 600), citedFindings: valid });
  }
  const nextSteps = (Array.isArray(obj.nextSteps) ? obj.nextSteps : []).filter((s): s is string => typeof s === "string").slice(0, 4).map((s) => s.slice(0, 300));
  return { summary: obj.summary.slice(0, 1500), uncertainty: String(obj.uncertainty ?? "").slice(0, 1200), nextSteps, adjustments, droppedCitations: dropped };
}

export async function runAiAnalyst(ai: AiRunner, model: string, incidentTitle: string, findings: Finding[], hypotheses: Hypothesis[], timeoutMs = 30_000): Promise<AiAssessment> {
  const { system, user } = buildPrompt(incidentTitle, findings, hypotheses);
  const call = ai.run(model, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    response_format: { type: "json_schema", json_schema: SCHEMA },
    max_tokens: 1200,
    temperature: 0.2,
  });
  const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Workers AI timed out after ${timeoutMs / 1000}s`)), timeoutMs));
  const raw = await Promise.race([call, timeout]);
  const parsed = validateAssessment(raw, findings, hypotheses);
  if (!parsed) throw new Error("Workers AI returned output that did not match the expected JSON schema");
  return parsed;
}

/** Applies bounded AI adjustments and re-ranks. Rule score remains visible alongside. */
export function applyAdjustments(hypotheses: Hypothesis[], assessment: AiAssessment): Hypothesis[] {
  const byId = new Map(assessment.adjustments.map((a) => [a.hypothesisId, a]));
  const updated = hypotheses.map((h) => {
    const a = byId.get(h.id);
    if (!a) return h;
    const confidence = round(clamp(h.confidence + a.adjustment, 0.05, 0.95));
    return {
      ...h,
      confidence,
      confidenceLabel: (confidence >= 0.65 ? "high" : confidence >= 0.35 ? "medium" : "low") as Hypothesis["confidenceLabel"],
      aiAdjustment: a.adjustment,
      aiRationale: a.rationale ? `${a.rationale}${a.citedFindings.length ? ` [cites ${a.citedFindings.join(", ")}]` : ""}` : null,
    };
  });
  return updated.sort((a, b) => b.confidence - a.confidence).map((h, i) => ({ ...h, rank: i + 1 }));
}
