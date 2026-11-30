# Implementation Plan

- [x] 1. Deterministic generator
  - [x] 1.1 Seeded RNG (mulberry32) with gaussian noise helpers
    - _Requirements: 1.2_
  - [x] 1.2 BuildContext: metric effects, templated log emitter, deployments, version tagging
    - _Requirements: 1.1, 1.3, 1.5_
  - [x] 1.3 Span-tree builder with fault profiles and handled cache errors
    - _Requirements: 1.1, 1.4_

- [x] 2. Scenarios
  - [x] 2.1 db-latency-spike with auth-service config decoy
    - _Requirements: 2.1_
  - [x] 2.2 bad-deploy with order-service deploy decoy
    - _Requirements: 2.2_
  - [x] 2.3 cache-failure with load-induced postgres anomaly and memory precursor
    - _Requirements: 2.3_
  - [x] 2.4 Store ground truth in `simulation_runs`, outside the engine input
    - _Requirements: 2.4_

- [x] 3. Monitors
  - [x] 3.1 Threshold rules with sustain window
    - _Requirements: 3.1, 3.4_
  - [x] 3.2 Symptom-first incident titles and impact-based severity
    - _Requirements: 3.2, 3.3_
  - [x]* 3.3 Detector unit tests (fires per scenario, silent on healthy data)
    - _Requirements: 3.1, 3.4_

- [x] 4. Replay and seeding
  - [x] 4.1 `POST /api/scenarios/:key/trigger` with rate limit and pruning
    - _Requirements: 4.1, 4.2_
  - [x] 4.2 Incremental, idempotent `POST /api/bootstrap`
    - _Requirements: 4.3_

- [x] 5. Evaluation
  - [x] 5.1 `npm run eval` CLI with non-zero exit on misses
    - _Requirements: 5.1, 5.2_
  - [x]* 5.2 20-seed ground-truth tests per scenario in Vitest
    - _Requirements: 5.3_
