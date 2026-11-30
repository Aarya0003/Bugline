# Implementation Plan

- [x] 1. Project foundation
  - [x] 1.1 Scaffold Vite + React + Tailwind v4 frontend and Hono Worker with Workers Static Assets
    - _Requirements: 1.1, 8.5_
  - [x] 1.2 Define the shared domain model in `shared/types.ts`
    - _Requirements: 2.1, 4.1_
  - [x] 1.3 Write the D1 schema migration
    - _Requirements: 2.1, 3.7_

- [x] 2. Persistence and incident lifecycle
  - [x] 2.1 Implement `db/repo.ts` with bulk inserts (≤100 params), row mappers and filtered queries
    - _Requirements: 2.1, 2.5_
  - [x] 2.2 Implement validated status transitions and timeline events in `core/incidents.ts`
    - _Requirements: 2.2, 2.3, 2.4_
  - [x]* 2.3 Unit-test the transition table
    - _Requirements: 2.2_

- [x] 3. Investigation engine
  - [x] 3.1 Metrics investigator (baseline, 4σ sustained change-point, saturation)
    - _Requirements: 3.1, 3.3_
  - [x] 3.2 Log investigator (signatures, new/bursting groups, peers, versions)
    - _Requirements: 3.1, 3.3_
  - [x] 3.3 Trace investigator (error origin, self-time hotspot)
    - _Requirements: 3.1, 3.3_
  - [x] 3.4 Deployment investigator (proximity, version-correlated errors, healthy-after-deploy)
    - _Requirements: 3.1, 4.3_
  - [x] 3.5 Dependency investigator and event correlator
    - _Requirements: 3.1, 4.5_
  - [x] 3.6 Root cause synthesizer with weighted supporting/contradicting evidence and ruled-out list
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_
  - [x] 3.7 Orchestrator emitting real step/finding/hypotheses/report events
    - _Requirements: 3.2, 3.3, 3.4_
  - [x]* 3.8 Engine tests across 20 seeds per scenario with evidence-integrity checks
    - **Property 1: Evidence integrity** · **Property 5: Determinism**
    - _Requirements: 4.2, 4.6_

- [x] 4. AI Analyst (Workers AI)
  - [x] 4.1 Prompt with evidence ids only; JSON-schema response
    - _Requirements: 5.1_
  - [x] 4.2 Validation: clamp ±0.15, drop unknown citations, neutralise uncited adjustments
    - _Requirements: 5.2, 5.3_
  - [x] 4.3 Fallback to rule-based with reason; engine labelling
    - _Requirements: 5.4, 5.5_
  - [x]* 4.4 Mocked-runner tests (valid, throwing, non-JSON, missing binding)
    - **Property 3: Bounded AI**
    - _Requirements: 5.2, 5.3, 5.4_

- [x] 5. Remediation
  - [x] 5.1 Proposal mapping per category with risk and command preview
    - _Requirements: 6.1_
  - [x] 5.2 Approval with typed confirmation; reject; simulated execute; mitigation on correct fix
    - _Requirements: 6.2, 6.3, 6.4, 6.5_
  - [x]* 5.3 API tests for the approval gate
    - **Property 4: Approval gate**
    - _Requirements: 6.2, 6.3_

- [x] 6. API surface
  - [x] 6.1 Incidents, status, notes, scoped telemetry, investigations (SSE + JSON)
    - _Requirements: 2.5, 3.2, 3.6, 7.1_
  - [x] 6.2 Overview, services health, telemetry explorer, history, scenarios, admin reset
    - _Requirements: 1.1, 1.3, 7.2, 8.3_
  - [x] 6.3 Security middleware (origin check, headers) and OpenAPI document
    - _Requirements: 8.1, 8.2, 8.5_
  - [x]* 6.4 End-to-end API tests against the D1 shim
    - _Requirements: 2.2, 3.5, 8.1, 8.2, 8.3_

- [x] 7. Frontend
  - [x] 7.1 Layout, navigation, replay menu, bootstrap gate
    - _Requirements: 1.5_
  - [x] 7.2 Overview (KPIs, service map, health, activity, severity, recent incidents)
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 7.3 Incident detail with live investigation, hypotheses, evidence timeline, remediation
    - _Requirements: 3.2, 3.3, 4.1, 6.2_
  - [x] 7.4 Incidents list, services graph, history, telemetry explorer, settings
    - _Requirements: 2.5, 7.1, 7.2, 7.3, 7.4, 8.4_
  - [x] 7.5 Verify desktop (1440 px) and mobile (375 px) rendering in a real browser
    - _Requirements: 1.1_

- [x] 8. Deployment
  - [x] 8.1 Create the remote D1 database and set its id in `wrangler.jsonc`
  - [x] 8.2 Apply remote migrations, set `ADMIN_TOKEN` secret, `wrangler deploy`
  - [x] 8.3 Verify the live URL end to end (bootstrap, investigate, remediation)
