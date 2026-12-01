# Bugline

*(formerly TraceMind)*

**AI-assisted incident investigation on Cloudflare.** Monitoring tells you *that* checkout is failing. Bugline tells you *why*: it correlates logs, metrics, distributed traces, deployments and the service dependency graph, ranks root-cause hypotheses with the evidence for **and against** each one, and proposes remediation that a human must approve.

> **Live demo:** https://tracemind.tracemind.workers.dev  ·  **Repository:** https://github.com/Aarya0003/TraceMind
> All telemetry in the demo is **simulated** by reproducible scenario replays and labelled as such.

![Incident investigation](docs/screenshots/investigation.png)

---

## The problem

During an incident, engineers jump between dashboards, log search, trace viewers and deploy history, trying to line up timestamps by hand. Alerts fire on symptoms (the gateway's 5xx rate), not causes (a slow query, a bad deploy, a cold cache). The first 20 minutes are spent forming and discarding hypotheses that a machine could have checked.

Bugline runs that investigation systematically and shows its work.

## Features

| Area | What you get |
|---|---|
| **Incident dashboard** | Active/total/resolved counts, MTTR, root-cause accuracy vs ground truth, service map with failure paths, service health table, 14-day activity, severity distribution, recent incidents |
| **Incident detail** | Severity, status lifecycle, description from fired monitors, blast radius graph, timeline, deployments, logs, metrics, traces, investigation, remediation |
| **Investigation engine** | 10 real steps streamed live over SSE: context → Metrics, Log, Trace, Deployment and Dependency investigators → Event Correlator → Root Cause Synthesizer → AI Analyst → Remediation Planner. Each step reports duration, records examined, sources and findings |
| **Evidence-backed hypotheses** | Title, explanation, category, suspected service, confidence, supporting evidence, contradicting evidence, related events, affected services, next steps — every claim cites a finding id. Alternatives that were checked and ruled out are listed |
| **Correlated timeline** | One lane per telemetry source on a shared time axis, with the first unhealthy change marked |
| **Workers AI review** | An LLM reviews the evidence, writes the summary/uncertainty and may adjust confidence by at most ±15 points with valid citations. Falls back to rule-based results (and says so) on any failure |
| **Human-controlled remediation** | Rollback / inspect / index / failover proposals with risk levels and command previews. Approval requires a named approver typing the action id; execution is always simulated |
| **Telemetry explorer** | Logs (server-side search), metrics, distributed traces with span waterfalls, deployments, dependency graph — filterable by stream and service |
| **Scenario replay** | Three reproducible incidents with known ground truth and deliberate decoys; monitors open the incident automatically |
| **History** | Every report persisted in D1, searchable, filterable by engine and ground-truth match |

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["React 19 SPA<br/>Vite · Tailwind v4 · TanStack Query"]
  end
  subgraph Cloudflare["Cloudflare Worker: tracemind"]
    ASSETS["Workers Static Assets<br/>(SPA fallback)"]
    API["Hono API /api/*<br/>zod validation · origin check"]
    subgraph Engine["Investigation engine"]
      direction TB
      CTX[Context] --> MET[Metrics] --> LOG[Logs] --> TRC[Traces] --> DEP[Deployments] --> TOP[Dependencies] --> COR[Correlator] --> SYN[Synthesizer] --> AIS[AI Analyst] --> REM[Remediation planner]
    end
    SIM["Scenario simulator<br/>+ threshold monitors"]
  end
  D1[("Cloudflare D1<br/>incidents · telemetry ·<br/>investigations · actions")]
  WAI["Workers AI<br/>llama-3.3-70b-instruct-fp8-fast"]

  UI -- "HTML/JS" --> ASSETS
  UI -- "JSON + SSE" --> API
  API --> Engine
  API --> SIM
  SIM --> D1
  Engine <--> D1
  AIS -. "evidence ids only,<br/>±0.15 bounded" .-> WAI
```

**Why this shape.** One Worker serves both the API and the SPA (current Cloudflare guidance: Workers Static Assets with `run_worker_first: ["/api/*"]`), so there is one deploy, one origin and no CORS. Investigations complete inside a single request, so progress is streamed straight from the engine over SSE — no Durable Object needed. KV and R2 are deliberately not used: D1 covers persistence, and adding them would be decoration.

### How the engine reasons

| Investigator | Technique | Example finding |
|---|---|---|
| Metrics | Baseline mean/σ before onset, 4σ breach sustained for 2 samples, capacity saturation | `postgres-primary active_connections rose 38 → 100 (2.6×)` |
| Logs | Signature normalisation (ids, numbers, IPs), new vs bursting error groups, peer services, version tags | `New error signature in payment-service (42×): TypeError: Cannot read properties of undefined (reading 'currency')` |
| Traces | Error origin = deepest erroring span; per-service self-time growth | `Errors originate in redis-cache spans (9 of 9 failing traces)` |
| Deployments | Proximity to onset; errors exclusive to the new version; healthy-after-deploy counter-evidence | `100% of new payment-service errors come from v2.14.0` |
| Dependencies | Unhealthy service whose dependencies are all healthy = root candidate | `postgres-primary is unhealthy while all of its dependencies are healthy` |

The **synthesizer** scores category templates (database saturation, cache failure, deployment regression, in-service fault, traffic surge) as Σ supporting − Σ contradicting evidence weights. Key counter-evidence rules: a database whose query volume tripled is being *overloaded by callers*, not failing on its own; a deploy to a service that stayed healthy is ruled out; errors that originate downstream exonerate the caller.

## AI vs rule-based — what is what

| Part | Implementation |
|---|---|
| Anomaly detection, log clustering, trace analysis, deployment correlation, topology, hypothesis ranking, remediation proposals | **Deterministic, rule-based** TypeScript (testable against ground truth) |
| Narrative summary, uncertainty explanation, per-hypothesis review, ±0.15 confidence adjustments, extra next steps | **Workers AI** (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`, JSON-schema output) when the `AI` binding is available |
| Report label | Every report says `ai-assisted` (with model id) or `rule-based`, plus a note explaining why |

The model only sees finding ids and titles. Citations to unknown findings are discarded; adjustments without a valid citation are neutralised. Seeded history uses the rule-based engine; interactive investigations use AI when available.

## Demo scenarios

| Scenario | What happens | Ground truth | Decoy the engine must reject |
|---|---|---|---|
| **Database latency spike** | Sequential scan on `orders.customer_email` saturates the connection pool; order/payment time out; gateway 504s | `database_saturation` on `postgres-primary` | auth-service config change 23 min earlier (service stayed healthy) |
| **Faulty deployment** | payment-service v2.14.0 throws `TypeError … 'currency'` on every charge; checkout 502s | `deployment_regression` on `payment-service` | order-service deploy 37 min earlier (errors originate downstream) |
| **Cache failure** | redis-cache hits maxmemory, is OOM-killed and restarts cold; postgres query load triples | `cache_failure` on `redis-cache` | postgres latency/CPU anomaly (load-induced, starts later) |

Ground truth is stored per replay in `simulation_runs` and is **never** passed to the engine; it is compared only after the report is complete.

### Judge walkthrough (≈ 3 minutes)

1. Open the app. On first visit it seeds 11 simulated incidents (≈ 5 seconds).
2. **Overview** — note the active incidents, MTTR and the service map with orange failure paths.
3. Click **Replay incident → Faulty deployment**. The monitors open a new incident and you land on it.
4. Click **Investigate incident**. Watch the 10 steps report real record counts and findings; the AI Analyst step shows whether Workers AI ran.
5. Read hypothesis #1 (*Regression introduced by payment-service v2.14.0*): open its supporting and contradicting evidence, then the correlated timeline and the ruled-out decoy deploy. The green box confirms the result against the scenario's ground truth.
6. In **Remediation**, choose *Review and approve* on the rollback, type the action id, approve, then *Execute in simulation*. The incident moves to **mitigated** and the timeline records who did what.
7. Try **Database latency spike** and **Cache failure** too, then browse **Telemetry** (open a failing trace) and **Investigation history**.

## Screenshots

| Overview | Incident investigation |
|---|---|
| ![Overview](docs/screenshots/overview.png) | ![Hypotheses and timeline](docs/screenshots/hypotheses.png) |
| **Services** | **Telemetry: trace waterfall** |
| ![Services](docs/screenshots/services.png) | ![Telemetry](docs/screenshots/telemetry.png) |
| **Remediation approval** | **Mobile (375 px)** |
| ![Remediation](docs/screenshots/remediation.png) | ![Mobile](docs/screenshots/mobile-incident.png) |

## Technology

React 19 · TypeScript 7 · Vite 8 · Tailwind CSS 4 · React Router 8 · TanStack Query 5 · Recharts 3 · Hono 4 · zod 4 · Cloudflare Workers + Static Assets · Cloudflare D1 · Cloudflare Workers AI · Vitest 5 · Wrangler 4.

## Getting started

```bash
git clone https://github.com/Aarya0003/TraceMind.git && cd TraceMind
npm install
cp .dev.vars.example .dev.vars          # local-only values, git-ignored
npm run db:migrate:local                # create the local D1 schema
npm run dev                             # API on :8787 (wrangler dev) + UI on :5173 (Vite)
```

Open http://localhost:5173. `npm run dev` uses the `local` Wrangler environment, which has **no Workers AI binding** (the AI binding always calls Cloudflare and needs a login), so reports are labelled rule-based. To use Workers AI locally run `npx wrangler login` and then `npm run dev:api:ai` instead of `npm run dev:api`.

Single-process alternative: `npm run preview` builds the SPA and serves everything from `wrangler dev` on http://127.0.0.1:8787.

### Environment variables

| Name | Where | Default | Purpose |
|---|---|---|---|
| `AI_MODEL` | `wrangler.jsonc` vars | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Workers AI model |
| `AI_ENABLED` | vars / `.dev.vars` | `true` (prod), `false` (local) | Force rule-based mode |
| `APP_ENV` | vars | `production` | Shown in Settings |
| `ADMIN_TOKEN` | **secret** (`wrangler secret put`) / `.dev.vars` | unset | Enables `POST /api/admin/reset` |

No secret is committed. `.dev.vars` and `.env*` are git-ignored.

## Deployment

```bash
npx wrangler login
npx wrangler d1 create tracemind        # paste database_id into wrangler.jsonc
npm run deploy                          # build → remote migrations → wrangler deploy
npx wrangler secret put ADMIN_TOKEN     # optional
```

Full guide with verification steps: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Testing

```bash
npm run typecheck && npm test && npm run eval
```

Latest local run: **50/50 tests passed**; ground-truth evaluation **100% top-1** on all three scenarios (25 seeds each by default, also 200 seeds each). Details, coverage and caveats: [docs/TESTING.md](docs/TESTING.md). CI runs the same checks on every push (`.github/workflows/ci.yml`).

## API

OpenAPI 3.1 at `/api/openapi.json`; human-readable reference in [docs/API.md](docs/API.md). Example:

```bash
curl -N -X POST https://tracemind.tracemind.workers.dev/api/incidents/INC-1011/investigations   # live SSE stream
```

## Security

- All inputs validated with zod; path ids checked with strict patterns; all SQL uses bound parameters.
- Cross-origin state-changing requests are rejected; API responses send `nosniff`, `no-store` and a strict referrer policy.
- `POST /api/admin/reset` requires `Authorization: Bearer $ADMIN_TOKEN` (timing-safe compare) and is disabled when the secret is unset.
- Generated commands are **never executed**. Remediation execution is simulated and says so.
- **There is no end-user authentication** in this demo. Anyone with the URL can replay scenarios, change status and approve simulated actions. Put Cloudflare Access in front of it for real use. The operator name in Settings is an audit label stored in the browser, not an identity.

## Limitations

- Telemetry is simulated by three scenario generators; there are no connectors to real observability backends yet.
- The engine and the scenarios were developed together. Perfect accuracy on these scenarios is not evidence of accuracy on real incidents.
- Confidence is a ranking signal derived from evidence weights, not a calibrated probability.
- Workers AI output can vary run to run; its influence is bounded and every report states whether AI was used.
- Scenario replays are rate-limited (30/hour, all users) and pruned beyond 40 to stay inside free-plan D1 limits.

## Roadmap

- OpenTelemetry (OTLP) ingestion and connectors for Prometheus, Loki, Tempo, Datadog
- Online anomaly detection on live streams (Workers + Durable Objects for per-service state)
- Learning from resolved incidents: weight tuning from post-mortem labels
- Slack / PagerDuty integration for incident updates, with approvals still in Bugline
- Real remediation adapters (Argo Rollouts, feature flags) behind Cloudflare Access with per-action RBAC
- Change-risk scoring for deploys before they ship

## Kiro integration and development workflow

The repository ships a complete [`.kiro/`](.kiro) directory, written to the formats used by **Kiro IDE 1.0.437** (verified against the installed Kiro application's own schemas):

| Kiro feature | Files | Purpose |
|---|---|---|
| **Specs** (requirements-first) | `.kiro/specs/incident-investigation/` and `.kiro/specs/scenario-simulation/` — `requirements.md` (user stories + EARS acceptance criteria), `design.md`, `tasks.md` (requirement-linked tasks, optional test tasks marked `*`), `.config.kiro` | The specification the implementation follows; tasks are checked off as built, deployment tasks remain open until done |
| **Steering** | `.kiro/steering/product.md`, `tech.md`, `structure.md`, `security.md` (`inclusion: always`); `investigation-engine.md`, `testing.md` (`inclusion: fileMatch`) | Project rules loaded into every agent session or when matching files are touched |
| **Hooks** (v2 JSON) | `.kiro/hooks/engine-tests-on-save.json`, `ground-truth-eval-on-scenario-save.json` (PostFileSave → command), `api-docs-sync.json` (PostFileSave → agent prompt), `verify-before-stop.json` (Stop → agent prompt), `block-env-file-writes.json` (PreToolUse → asks before writing secrets files) | Automatic verification: engine edits re-run tests, scenario edits re-run the ground-truth evaluation |
| **Custom agents** | `.kiro/agents/investigation-engineer.md`, `scenario-author.md`, `security-reviewer.md` | Specialised agents with scoped tools and project-specific rules |
| **MCP** | `.kiro/settings/mcp.json` | Cloudflare documentation MCP server for current Workers/D1/AI docs |

**How it was used.** This codebase was implemented by an AI coding agent (Claude Code) in a terminal session, following the spec → design → tasks structure above and the steering rules. Kiro IDE is installed on the development machine, but its agent cannot be driven headlessly from a terminal, so the `.kiro/` files were authored directly in Kiro's formats rather than generated by clicking through Kiro's UI. Open the folder in Kiro to see the specs in the Specs panel, run tasks, and have the hooks and steering apply to Kiro's agent.

## License

[MIT](LICENSE)
