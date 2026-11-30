import { describe, expect, it } from "vitest";
import { MAX_AI_ADJUSTMENT, validateAssessment, type AiRunner } from "../worker/src/investigation/ai";
import { investigate } from "../worker/src/investigation/engine";
import { simulateIncident, toInvestigationInput } from "../worker/src/simulation/pipeline";

const sim = simulateIncident("bad-deploy", "ai-run", 77, Date.UTC(2026, 10, 30, 12));

function mockAi(respond: (input: Record<string, unknown>) => unknown): AiRunner & { calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    run: async (_model, input) => {
      calls.push(input);
      return respond(input);
    },
  };
}

const runWith = (ai: AiRunner | null, reason?: string) =>
  investigate({ investigationId: "inv_ai", incidentId: "INC-2", loadInput: async () => toInvestigationInput(sim), ai, aiModel: ai ? "@cf/test/model" : null, aiUnavailableReason: reason, groundTruth: sim.groundTruth });

describe("AI Analyst (Workers AI) integration", () => {
  it("applies bounded, evidence-cited adjustments and labels the report ai-assisted", async () => {
    const ai = mockAi(() => ({
      response: {
        summary: "payment-service v2.14.0 introduced a TypeError [F-DEP-3].",
        uncertainty: "Canary data unavailable.",
        nextSteps: ["Roll back after approval"],
        assessments: [
          { hypothesisId: "H1", adjustment: 0.5, rationale: "Deploy timing and version tags agree", citedFindings: ["F-DEP-3", "F-DEP-4"] },
          { hypothesisId: "H2", adjustment: -0.1, rationale: "Hallucinated support", citedFindings: ["F-NOPE-1"] },
          { hypothesisId: "H99", adjustment: 0.1, rationale: "Unknown hypothesis", citedFindings: ["F-DEP-3"] },
        ],
      },
    }));
    const report = await runWith(ai);
    expect(ai.calls).toHaveLength(1);
    const prompt = JSON.stringify(ai.calls[0]);
    expect(prompt).toContain("F-DEP-3"); // evidence ids are given to the model
    expect(prompt).toContain("ONLY reason from the evidence");
    expect(report.engine).toBe("ai-assisted");
    expect(report.model).toBe("@cf/test/model");
    expect(report.steps.find((s) => s.key === "ai")?.status).toBe("completed");
    const h1 = report.hypotheses.find((h) => h.id === "H1")!;
    expect(h1.aiAdjustment).toBe(MAX_AI_ADJUSTMENT); // 0.5 clamped to 0.15
    const h2 = report.hypotheses.find((h) => h.id === "H2");
    if (h2) expect(h2.aiAdjustment).toBe(0); // no valid citation → neutralised
    expect(report.aiNote).toMatch(/discarded/);
    expect(report.summary).toContain("TypeError");
    expect(report.evaluation?.topMatched).toBe(true);
  });

  it("falls back to rule-based results when Workers AI throws", async () => {
    const report = await runWith(mockAi(() => Promise.reject(new Error("upstream 503"))));
    expect(report.status).toBe("completed");
    expect(report.engine).toBe("rule-based");
    expect(report.aiNote).toContain("upstream 503");
    expect(report.hypotheses[0].aiAdjustment).toBeNull();
  });

  it("falls back when the model returns non-JSON", async () => {
    const report = await runWith(mockAi(() => ({ response: "Sure! The root cause is probably DNS." })));
    expect(report.engine).toBe("rule-based");
    expect(report.aiNote).toMatch(/did not match the expected JSON schema/);
  });

  it("skips the AI step with an explicit reason when no binding is configured", async () => {
    const report = await runWith(null, "No Workers AI binding configured; rule-based engine only.");
    expect(report.steps.find((s) => s.key === "ai")?.status).toBe("skipped");
    expect(report.aiNote).toContain("No Workers AI binding");
  });

  it("validateAssessment accepts JSON embedded in text and rejects missing summary", () => {
    const findings = [{ id: "F-MET-1" }] as never;
    const hyps = [{ id: "H1" }] as never;
    const ok = validateAssessment('```json\n{"summary":"s","uncertainty":"u","nextSteps":[],"assessments":[{"hypothesisId":"H1","adjustment":-0.4,"rationale":"r","citedFindings":["F-MET-1"]}]}\n```', findings, hyps);
    expect(ok?.adjustments[0].adjustment).toBe(-MAX_AI_ADJUSTMENT);
    expect(validateAssessment({ response: { uncertainty: "x" } }, findings, hyps)).toBeNull();
  });
});
