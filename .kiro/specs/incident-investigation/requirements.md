# Requirements Document

## Introduction

TraceMind helps on-call engineers find *why* a production incident happened. It correlates logs, metrics, distributed traces, deployment events and service dependencies, ranks root-cause hypotheses with explicit supporting and contradicting evidence, and proposes remediation that a human must approve. This spec covers the incident lifecycle, the investigation engine, the AI review step, remediation, history and the dashboard. Scenario simulation is specified separately in `../scenario-simulation`.

## Requirements

### Requirement 1: Incident dashboard

**User Story:** As an incident commander, I want a single overview of incident health, so that I can see what is on fire and how fast we usually recover.

#### Acceptance Criteria

1. WHEN the overview loads THE SYSTEM SHALL display total, active and resolved incident counts, mean time to resolution, investigation count and root-cause accuracy against simulated ground truth.
2. THE SYSTEM SHALL display a severity distribution (SEV1–SEV4) and an incidents-opened-vs-resolved chart for the last 14 days.
3. THE SYSTEM SHALL display the health of every service (healthy, degraded, suspected root cause) with error rate and p95 latency.
4. THE SYSTEM SHALL list the six most recent incidents with severity, status, affected services and the latest top hypothesis.
5. WHERE data is simulated THE SYSTEM SHALL label it as simulated.

### Requirement 2: Incident records and lifecycle

**User Story:** As an on-call engineer, I want each incident to carry its full context and a controlled status lifecycle, so that the team shares one source of truth.

#### Acceptance Criteria

1. THE SYSTEM SHALL store for each incident: id, title, description, severity, status, affected services, start, detection and resolution times, detection signals and a timeline of events.
2. WHEN a status change is requested THE SYSTEM SHALL accept only the transitions open→{investigating, identified, mitigated, resolved}, investigating→{identified, mitigated, resolved}, identified→{investigating, mitigated, resolved}, mitigated→{investigating, resolved} and resolved→open, and SHALL reject others with HTTP 409.
3. WHEN an incident is resolved THE SYSTEM SHALL record `resolvedAt`; WHEN it is reopened THE SYSTEM SHALL clear it.
4. WHEN any status change, note, investigation or remediation occurs THE SYSTEM SHALL append a timeline event with actor and timestamp.
5. THE SYSTEM SHALL support search by text and filtering by severity, status (including "active") and affected service, with pagination.

### Requirement 3: Investigation workflow

**User Story:** As an on-call engineer, I want to start an investigation and watch each step run, so that I can trust how the conclusion was reached.

#### Acceptance Criteria

1. WHEN the user clicks "Investigate incident" THE SYSTEM SHALL run, in order, context retrieval, the Metrics, Log, Trace, Deployment and Dependency investigators, the Event Correlator, the Root Cause Synthesizer, the AI Analyst and the Remediation Planner.
2. WHILE an investigation runs THE SYSTEM SHALL stream a Server-Sent Event for every step start and completion, every finding, the hypotheses and the final report.
3. FOR EACH step THE SYSTEM SHALL report its status, measured duration, records examined, sources inspected, findings produced and a summary.
4. IF a step is not executed (for example the AI step without a binding) THEN THE SYSTEM SHALL mark it `skipped` with the reason.
5. WHEN an investigation starts on an `open` incident THE SYSTEM SHALL move it to `investigating`; WHEN it completes with a top confidence ≥ 0.5 THE SYSTEM SHALL move it to `identified`.
6. IF an investigation for the same incident is already running THEN THE SYSTEM SHALL reject a second one with HTTP 409.
7. THE SYSTEM SHALL persist every report so it survives reloads and appears in history.

### Requirement 4: Evidence-backed hypotheses

**User Story:** As an on-call engineer, I want ranked root-cause hypotheses with their evidence, so that I can act on the most likely cause and know what would change the conclusion.

#### Acceptance Criteria

1. EACH hypothesis SHALL contain a title, explanation, category, suspected service, confidence score and label, supporting evidence, contradicting evidence (when any), related events, affected services and recommended investigation steps.
2. EVERY evidence reference SHALL point to a finding that exists in the same report.
3. THE SYSTEM SHALL NOT emit a hypothesis without supporting evidence or with a net evidence score ≤ 1; such candidates SHALL be listed as ruled out with the reason.
4. THE SYSTEM SHALL explain uncertainty, including the margin between the top two hypotheses and whether contradicting evidence exists.
5. THE SYSTEM SHALL check and report alternatives that were ruled out (for example an ingress traffic surge when gateway traffic is flat).
6. WHERE the incident is simulated THE SYSTEM SHALL compare the top hypothesis with the scenario's ground truth after the engine finishes and show the result, without giving the engine access to the label.

### Requirement 5: AI-assisted analysis with honest fallback

**User Story:** As an engineer, I want an AI reviewer to summarise the evidence when available, so that I get a readable narrative without losing traceability.

#### Acceptance Criteria

1. WHERE a Workers AI binding is configured and enabled THE SYSTEM SHALL send only finding ids, titles and hypotheses to the model and request JSON matching a schema.
2. THE SYSTEM SHALL limit any AI confidence adjustment to ±0.15 per hypothesis and SHALL neutralise adjustments that cite no valid finding id.
3. THE SYSTEM SHALL discard citations to unknown findings and report how many were discarded.
4. IF the model call fails, times out or returns invalid output THEN THE SYSTEM SHALL keep the rule-based results, label the report `rule-based` and record the reason.
5. THE SYSTEM SHALL label every report as `ai-assisted` (with model id) or `rule-based` in the API and the UI.

### Requirement 6: Human-controlled remediation

**User Story:** As an incident commander, I want remediation proposals that require explicit approval, so that no automated change can make things worse.

#### Acceptance Criteria

1. WHEN an investigation completes THE SYSTEM SHALL propose remediation actions for the top hypotheses with confidence ≥ 0.3, each with a risk level and a command preview.
2. THE SYSTEM SHALL require an approver name and the exact action id as typed confirmation before an action becomes `approved`.
3. IF execution is requested for an action that is not approved THEN THE SYSTEM SHALL reject it with HTTP 409.
4. WHEN an approved action is executed THE SYSTEM SHALL simulate the outcome only, state that no infrastructure was changed, and SHALL NOT run the command preview.
5. WHEN a simulated fix targets the scenario's actual root-cause service THE SYSTEM SHALL move the incident to `mitigated`.

### Requirement 7: Telemetry explorer and dependency graph

**User Story:** As an engineer, I want to browse the raw telemetry and the service graph, so that I can verify findings myself.

#### Acceptance Criteria

1. THE SYSTEM SHALL provide logs, metrics, distributed traces, deployments and dependency graph views with timestamps.
2. THE SYSTEM SHALL support server-side log search and filtering by stream, service and level, and trace filtering by status and service.
3. WHEN a trace is opened THE SYSTEM SHALL show a span waterfall with service, operation, duration and error messages.
4. THE SYSTEM SHALL render an interactive dependency graph that highlights affected services, failure paths and the suspected root cause.

### Requirement 8: Security and operability

**User Story:** As a maintainer, I want safe defaults and clear limitations, so that the demo cannot be mistaken for a secured production system.

#### Acceptance Criteria

1. THE SYSTEM SHALL validate all query parameters, path ids and request bodies and return HTTP 400 with details for invalid input.
2. THE SYSTEM SHALL reject state-changing requests whose `Origin` header is a foreign origin.
3. THE SYSTEM SHALL protect data reset with a bearer token stored as a Worker secret, and SHALL disable it when no token is configured.
4. THE SYSTEM SHALL document that there is no end-user authentication in demo mode.
5. THE SYSTEM SHALL serve an OpenAPI 3.1 description at `/api/openapi.json`.
