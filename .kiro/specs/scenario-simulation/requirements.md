# Requirements Document

## Introduction

TraceMind is demonstrated and evaluated on simulated incidents whose root cause is known. This spec covers the deterministic telemetry generator, the three incident scenarios, the monitors that turn telemetry into incidents, replay, demo-data seeding and ground-truth evaluation.

## Requirements

### Requirement 1: Reproducible, interconnected telemetry

**User Story:** As a judge, I want realistic telemetry that hangs together across sources, so that the investigation has something genuine to correlate.

#### Acceptance Criteria

1. THE SYSTEM SHALL generate, per replay, one hour of 1-minute metric samples for six services (api-gateway, auth-service, order-service, payment-service, postgres-primary, redis-cache), structured logs, distributed traces and deployment events.
2. WHEN the same scenario, seed and anchor time are used THE SYSTEM SHALL produce identical telemetry.
3. THE SYSTEM SHALL tag logs and spans with the running service version, derived from deployment events.
4. THE SYSTEM SHALL link error logs to traces (shared trace id) where an erroring span exists nearby.
5. THE SYSTEM SHALL include healthy background noise (including occasional baseline warnings) so that signature novelty is meaningful.

### Requirement 2: Three scenarios with ground truth

**User Story:** As a developer, I want scenarios with known root causes and deliberate decoys, so that the engine can be evaluated honestly.

#### Acceptance Criteria

1. THE SYSTEM SHALL provide `db-latency-spike`: a slow sequential-scan query saturates postgres-primary's connection pool; downstream services time out; ground truth `database_saturation` on `postgres-primary`; decoy: an unrelated auth-service config change 23 minutes earlier.
2. THE SYSTEM SHALL provide `bad-deploy`: payment-service v2.14.0 throws a TypeError on every charge; ground truth `deployment_regression` on `payment-service`; decoy: an order-service deployment 37 minutes earlier.
3. THE SYSTEM SHALL provide `cache-failure`: redis-cache hits maxmemory, is OOM-killed and restarts cold, tripling postgres load; ground truth `cache_failure` on `redis-cache`; the postgres anomaly is load-induced.
4. THE SYSTEM SHALL store ground truth per replay separately from the telemetry and SHALL NOT expose it to the engine.

### Requirement 3: Monitors and incident detection

**User Story:** As an on-call engineer, I want incidents opened by monitors rather than by hand, so that the flow starts the way real incidents do.

#### Acceptance Criteria

1. THE SYSTEM SHALL evaluate threshold monitors (error rate, p95 latency, cache hit ratio, connection saturation) that fire after two consecutive breaching samples.
2. WHEN monitors fire THE SYSTEM SHALL open one incident whose title describes the user-facing symptom (gateway first), listing all fired alerts in the description.
3. THE SYSTEM SHALL derive severity from customer impact at the gateway: SEV1 ≥ 10% edge errors; SEV2 ≥ 4% edge errors or ≥ 10× edge latency; SEV3 any edge symptom; SEV4 internal-only.
4. IF no monitor fires THEN THE SYSTEM SHALL NOT open an incident.

### Requirement 4: Replay and seeding

**User Story:** As a judge, I want to trigger incidents on demand and land on a populated dashboard, so that I can evaluate the product immediately.

#### Acceptance Criteria

1. WHEN the user chooses "Replay incident" and a scenario THE SYSTEM SHALL generate fresh telemetry ending now, run the monitors and open the incident.
2. THE SYSTEM SHALL limit replays to 30 per hour across all users and prune the oldest user replays beyond 40.
3. WHEN the app is first opened on an empty database THE SYSTEM SHALL seed 11 incidents over the past 14 days (9 resolved with investigations and remediation history, 2 active) in idempotent increments of at most two replays per request.

### Requirement 5: Ground-truth evaluation

**User Story:** As a developer, I want a repeatable accuracy measurement, so that engine changes cannot silently regress.

#### Acceptance Criteria

1. THE SYSTEM SHALL provide `npm run eval [seeds]` that replays every scenario with N seeds and reports top-1 accuracy, presence in the ranked list and mean top confidence.
2. THE SYSTEM SHALL exit non-zero when any replay's top hypothesis misses the ground truth.
3. THE automated test suite SHALL check top-1 correctness for 20 seeds per scenario.
