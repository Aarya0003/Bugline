---
inclusion: always
---

# Repository structure

```
shared/types.ts                  Domain model shared by Worker and UI (single source of truth)
migrations/0001_initial.sql      D1 schema
worker/src/
  index.ts                       Hono app, security middleware, assets passthrough
  routes/incidents.ts            Incidents, status, notes, telemetry, investigations (SSE)
  routes/misc.ts                 Health, bootstrap, overview, services, telemetry explorer, history, remediation, scenarios, admin
  core/                          Use-cases: incidents, investigations, remediation, seed
  db/repo.ts                     All SQL lives here (row mappers, bulk inserts, queries)
  simulation/                    Deterministic telemetry generator + 3 scenarios + pipeline
  detection/detector.ts          Threshold monitors → incident (title = user-facing symptom)
  investigation/                 The engine: metrics, logs, traces, deployments, topology, correlate, synthesize, ai, remediation, engine
  openapi.ts                     OpenAPI 3.1 document served at /api/openapi.json
web/src/
  pages/                         Overview, Incidents, IncidentDetail, Services, History, Telemetry, Settings
  components/                    Investigation (live stream), Remediation, ServiceGraph, telemetry views, charts, ui primitives
  lib/api.ts                     Typed API client + SSE reader
tests/                           Vitest suites + D1 shim
scripts/evaluate.ts              Ground-truth evaluation CLI
.kiro/                           Specs, steering, hooks, custom agents, MCP settings
```

## Conventions
- New SQL goes in `db/repo.ts`; routes stay thin and call `core/*`.
- New investigators follow the `run*Investigator(state) → { recordsExamined, sources, summary }` contract and push `Finding`s with a stable id prefix.
- UI text is sentence case; labels describe what the user sees, not internals.
- Colours for evidence sources come from the `--color-src-*` tokens (validated for colour-vision deficiency) and are never reused for status.
