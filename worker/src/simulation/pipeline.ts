import type { Incident, ScenarioKey } from "../../../shared/types";
import { DEPENDENCIES, SERVICES } from "../catalog";
import { buildIncidentFromSignals, evaluateMonitors } from "../detection/detector";
import type { InvestigationInput } from "../investigation/context";
import { generateRun, type GroundTruth } from "./scenarios";
import type { GeneratedTelemetry } from "./generator";

export interface SimulatedIncident {
  telemetry: GeneratedTelemetry;
  groundTruth: GroundTruth;
  incident: Omit<Incident, "id" | "number" | "status" | "resolvedAt" | "createdAt" | "updatedAt">;
}

/** Telemetry generation → monitor evaluation → incident. Pure function (no I/O), used by the API, seeding, tests and eval. */
export function simulateIncident(scenario: ScenarioKey, runId: string, seed: number, anchorTs: number): SimulatedIncident {
  const run = generateRun(scenario, runId, seed, anchorTs);
  const signals = evaluateMonitors(run.series);
  const detected = buildIncidentFromSignals(signals);
  if (!detected) throw new Error(`Scenario ${scenario} (seed ${seed}) produced no alert — detector thresholds not met`);
  const { groundTruth, ...telemetry } = run;
  return {
    telemetry,
    groundTruth,
    incident: {
      title: detected.title,
      description: detected.description,
      severity: detected.severity,
      affectedServices: detected.affectedServices,
      startedAt: detected.startedAt,
      detectedAt: detected.detectedAt,
      runId,
      scenario,
      isSimulated: true,
      detection: detected.signals,
    },
  };
}

/** Builds an in-memory engine input (used by tests / eval, mirrors what the D1 loader returns). */
export function toInvestigationInput(sim: SimulatedIncident, id = "INC-TEST"): InvestigationInput {
  const now = sim.incident.detectedAt;
  return {
    incident: { ...sim.incident, id, number: 0, status: "open", resolvedAt: null, createdAt: now, updatedAt: now },
    services: SERVICES,
    dependencies: DEPENDENCIES,
    logs: sim.telemetry.logs,
    series: sim.telemetry.series,
    spans: sim.telemetry.spans,
    deployments: sim.telemetry.deployments,
  };
}
