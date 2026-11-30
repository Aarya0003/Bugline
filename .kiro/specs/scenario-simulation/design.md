# Design Document

## Overview

`simulateIncident(scenario, runId, seed, anchorTs)` is a pure function: **generate telemetry → evaluate monitors → build incident**. It is used by the API (`POST /api/scenarios/:key/trigger`), the seeder, the tests and the evaluation CLI, so all of them exercise exactly the same code.

```mermaid
flowchart LR
  S[Scenario definition] --> G[BuildContext + seeded RNG]
  G --> M[Metric series with effects]
  G --> L[Baseline + incident logs]
  G --> T[Span trees with fault profile]
  G --> D[Deployments]
  M --> MON[Monitors] --> INC[Incident]
  S --> GT[(Ground truth, stored separately)]
```

## Generator

- 61 samples × 1 minute ending at the anchor; onset index 44–46 (seeded).
- `shift(from, target, ramp, noise)` builds metric effects; baselines carry per-metric relative noise.
- Versions are derived from deployments, so a log line or span emitted after `v2.14.0` rolls out carries `version: v2.14.0`.
- Traces: 18 per replay (half before onset, half after, mimicking tail-based sampling); checkout and order-history shapes; fault profiles add DB latency/timeouts, payment exceptions or cache refusals. Cache errors are handled by callers (fallback to DB) and do not propagate.
- Per-replay intensity: gateway impact is scaled by a seeded factor so severities vary realistically.

## Monitors

Rules with `sustain = 2`: `high_error_rate` (> max(2, 5×baseline)), `high_latency` (> 3× baseline), `cache_hit_drop` (< 60%), `connection_saturation` (≥ 90% of capacity). Baseline = mean of the first half of the series.

## Seeding

`SEED_PLAN` lists 11 items (scenario, seed, age, final status, MTTR, investigate?, remediate?). Each `POST /api/bootstrap` claims at most two items with `INSERT OR IGNORE INTO meta('seed_item_i')`, so concurrent visitors never duplicate work. Seeded investigations run the rule-based engine with an injected clock so their timelines read chronologically.

## Evaluation

`scripts/evaluate.ts` replays each scenario with seeds `k × 7919` and checks `{category, service}` of the top hypothesis. Tests use a different seed family (`k × 104729`) to avoid overfitting to one set.
