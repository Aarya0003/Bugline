# Design Document

## Overview

A single Cloudflare Worker serves both the API (`/api/*`, Hono) and the React SPA (Workers Static Assets). D1 stores incidents, telemetry, investigations and remediation actions. The investigation engine is a deterministic pipeline of investigators that produce **findings**; a synthesizer turns findings into **hypotheses** with weighted supporting and contradicting evidence. Workers AI optionally reviews the result with tightly bounded influence.

```mermaid
flowchart LR
  UI[React SPA] -- fetch / SSE --> W[Worker: Hono API]
  W --> D1[(D1)]
  W -- optional --> AI[Workers AI]
  subgraph Engine
    C[Context] --> M[Metrics] --> L[Logs] --> T[Traces] --> DP[Deployments] --> TP[Topology] --> CR[Correlator] --> S[Synthesizer] --> A[AI Analyst] --> R[Remediation Planner]
  end
  W --> Engine
```

## Architecture decisions

| Decision | Choice | Rationale |
|---|---|---|
| Hosting | One Worker with static assets | Current Cloudflare recommendation; one deploy, same origin, no CORS |
| Progress transport | SSE over `POST` (fetch stream) | Events are emitted by the engine itself, so progress is real; no Durable Object needed for a single-request job |
| Durable Objects / KV / R2 | Not used | Investigations finish inside one request; D1 covers persistence. Adding them would be decorative |
| AI role | Reviewer, not oracle | Keeps conclusions traceable; the deterministic engine is testable against ground truth |
| Seeding | Incremental `POST /api/bootstrap` | Keeps per-request CPU low on the free plan; claims are atomic (`INSERT OR IGNORE` into `meta`) |

## Components and interfaces

- `InvestigationInput` — incident, services, dependencies, logs, metric series, spans, deployments. **Excludes ground truth.**
- `WorkingState` — findings, anomalies, log groups, trace stats, onset, unhealthy services, root candidates.
- Investigator contract — `(state) → { recordsExamined, sources, summary }`, appends `Finding`s.
- `investigate(opts)` — runs steps, emits `InvestigationEvent`s (`started`, `step`, `finding`, `hypotheses`, `report`, `error`).

### Investigators
| Step | Technique | Finding kinds |
|---|---|---|
| Metrics | Baseline mean/σ before `startedAt − 8 min`; 4σ breach sustained for 2 samples; per-metric noise floors | `metric_anomaly`, `saturation` |
| Logs | Message signatures (ids, numbers, IPs normalised); new vs bursting warn/error groups; peers and version tags | `new_error_signature`, `error_burst` |
| Traces | Error origin = erroring span with no erroring child; self-time growth per service | `error_origin`, `latency_hotspot` |
| Deployments | Proximity to onset (≤10 min strongest); new error signatures exclusive to the new version and starting ≤15 min after rollout; healthy-after-deploy counter-evidence | `deploy_before_onset`, `version_correlated_errors`, `post_deploy_healthy` |
| Topology | Unhealthy service whose dependencies are all healthy → root candidate; otherwise propagation | `root_candidate`, `propagation` |

### Synthesizer
Templates per category (`database_saturation`, `cache_failure`, `deployment_regression`, `dependency_failure`, `traffic_surge`) collect weighted evidence. Key counter-evidence: load-induced DB anomalies, earlier anomalies elsewhere, healthy-after-deploy, downstream error origins.

## Data model

See `migrations/0001_initial.sql`: `services`, `service_dependencies`, `simulation_runs` (ground truth), `incidents`, `incident_events`, `logs`, `metric_series` (points as JSON array per series), `spans`, `deployments`, `investigations` (report JSON + summary columns), `remediation_actions`, `meta`.

## Error handling

- `HttpError` → JSON `{ error, details }` with the right status; unknown errors → 500 without internals.
- Engine step failure → report `status: failed`, error event, persisted.
- AI failure → rule-based report with `aiNote`.

## Correctness properties

1. **Evidence integrity:** every `EvidenceRef.findingId` exists in `report.findings`.
2. **Ground-truth isolation:** the engine input type has no ground-truth field; evaluation runs after `report` is complete.
3. **Bounded AI:** `|aiAdjustment| ≤ 0.15`, and is 0 without a valid citation.
4. **Approval gate:** an action reaches `executed` only from `approved`, which requires the typed id.
5. **Determinism:** same scenario + seed + anchor ⇒ identical findings and hypotheses.

## Testing strategy

Unit tests (signatures, stats, detector, transitions), engine tests across 20 seeds per scenario, AI integration tests with a mocked runner, API tests against a real SQLite engine via the D1 shim, plus `npm run eval` for broader ground-truth evaluation.
