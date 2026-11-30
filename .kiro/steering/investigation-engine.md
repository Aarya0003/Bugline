---
inclusion: fileMatch
fileMatchPattern: ["worker/src/investigation/**", "worker/src/simulation/**", "worker/src/detection/**", "scripts/evaluate.ts"]
---

# Investigation engine rules

## Pipeline (order matters)
`context → metrics → logs → traces → deployments → topology → correlate → synthesize → ai → remediation`

- **metrics** sets `state.onset` (earliest *unhealthy* anomaly); deployments and correlation depend on it.
- **deployments** needs log groups (version-tag cross-check) and anomalies (`post_deploy_healthy` counter-evidence).
- **topology** marks a service as a root candidate when it is unhealthy and none of its dependencies are.

## Evidence rules
- A hypothesis is only emitted if its score (Σ supporting − Σ contradicting weights) is > 1 and it has at least one supporting finding. Everything else goes to `ruledOut` with the reason.
- Weights are scaled by finding strength: `weight × (0.5 + 0.5 × strength)`.
- Confidence = `score/(score+4) × (0.55 + 0.45 × score/maxScore)`, clamped to [0.05, 0.95]. It is a ranking signal, not a calibrated probability — say so in UI copy.
- Load-induced database anomalies (query volume ≥ 1.8×) must count *against* "database saturation".

## AI step
- The model sees only finding ids/titles and hypotheses. It may adjust each confidence by at most ±0.15 and must cite valid finding ids; otherwise the adjustment is neutralised (`validateAssessment`).
- Any AI failure (timeout, bad JSON, missing binding) leaves rule-based results and sets `report.aiNote`. Never throw from the AI step.

## Ground truth
- `simulation_runs.ground_truth_json` is used **only** for `report.evaluation` after the engine finishes. The engine input type (`InvestigationInput`) must never include it.
- Any change here must keep `npm run eval` at 100% top-1 on all three scenarios. If a change lowers accuracy, fix the engine — do not tune the scenario to the engine without explaining why the scenario was unrealistic.
