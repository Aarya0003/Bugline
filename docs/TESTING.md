# Testing

```bash
npm run typecheck     # tsc for worker + web
npm test              # vitest: unit, engine, AI integration, API end-to-end
npm run eval          # ground-truth evaluation, 25 seeds per scenario
npm run eval -- 200   # larger run
```

## What is covered

| Suite | File | What it proves |
|---|---|---|
| Units | `tests/units.test.ts` | Log signature normalisation, statistics, deployment proximity scoring, seeded RNG, monitors fire for each scenario and stay silent on healthy data, telemetry cross-links (logs ↔ traces, version tags), status transition table |
| Engine | `tests/investigation.test.ts` | For each of the 3 scenarios: top-1 root cause correct on 20 seeds; every evidence id exists; every step ran and reported sources; streamed events mirror steps/findings; chronological correlation; ruled-out alternatives; scenario-specific reasoning (decoy deploys dismissed, load-induced DB anomaly ranked below the cache failure); determinism |
| AI integration | `tests/ai.test.ts` | Mocked Workers AI: adjustments clamped to ±0.15, hallucinated citations discarded, uncited adjustments neutralised, fallback on exceptions and non-JSON output, explicit skip without a binding |
| API end-to-end | `tests/api.test.ts` | Through `worker.fetch` against a real SQLite engine (D1 shim + real migration): incremental seeding and idempotency, overview KPIs, search/filter/validation, incident detail and telemetry, scenario trigger → SSE investigation → persisted report → remediation approval gate → simulated execution → mitigation, status transitions, notes, telemetry explorer, Origin check, security headers, malformed JSON, admin token |

## Latest results (run on 2026-11-30, Windows 11, Node 24.15)

```
npm run typecheck   → exit 0 (worker + web)

npm test
 Test Files  4 passed (4)
      Tests  50 passed (50)

npm run eval
db-latency-spike   top-1 25/25 (100%)  in-list 25/25  mean top confidence 73%
bad-deploy         top-1 25/25 (100%)  in-list 25/25  mean top confidence 73%
cache-failure      top-1 25/25 (100%)  in-list 25/25  mean top confidence 72%

npx tsx scripts/evaluate.ts 200
db-latency-spike   top-1 200/200 (100%)  in-list 200/200  mean top confidence 73%
bad-deploy         top-1 200/200 (100%)  in-list 200/200  mean top confidence 73%
cache-failure      top-1 200/200 (100%)  in-list 200/200  mean top confidence 72%
```

Additional checks performed:
- `wrangler dev --env local` (real workerd runtime + local D1): seeding, scenario trigger, SSE investigation (20 step events, 30 findings, final report matching ground truth) and SPA routing verified with curl.
- Browser verification with Playwright at 1440 px and 375 px: all seven pages render with no console errors and no horizontal overflow; the approve → execute remediation flow was driven through the UI.
- `actionlint` and `zizmor` on the CI workflow: no findings.

## Honest caveats

- The scenarios and the engine were developed together. 100% accuracy shows the engine handles these three failure modes and their decoys across many random seeds; it does **not** prove accuracy on real-world incidents.
- The AI step is tested with a mocked runner. Real Workers AI output quality depends on the model and was verified only on the live deployment (see README).
