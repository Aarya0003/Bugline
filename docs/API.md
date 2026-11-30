# TraceMind API

Base path: `/api`. All responses are JSON unless noted. The machine-readable description is served at **`GET /api/openapi.json`** (OpenAPI 3.1).

Errors use `{ "error": string, "details"?: [...] }` with status 400 (validation), 401/403 (admin), 404, 409 (state conflict), 429 (rate limit) or 500.

> Demo mode has **no end-user authentication**. Only `/api/admin/*` is protected. State-changing requests from foreign origins are rejected.

## Platform

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | DB status, AI binding/model, admin-reset availability, seed time |
| POST | `/bootstrap` | Seed demo data incrementally. Call until `done: true` (≤ 2 scenario replays per call) |
| GET | `/overview` | KPIs, severity/status counts, 14-day activity, service health, recent incidents |
| GET | `/services` | Services with health + dependency edges |

## Incidents

| Method | Path | Purpose |
|---|---|---|
| GET | `/incidents?q=&severity=&status=&service=&limit=&offset=` | Search and filter. `status=active` = not resolved |
| GET | `/incidents/{id}` | Incident, timeline events, related deployments |
| PATCH | `/incidents/{id}/status` | `{ status, actor?, note? }` — validated transitions (409 otherwise) |
| POST | `/incidents/{id}/notes` | `{ message, actor? }` |
| GET | `/incidents/{id}/telemetry?type=logs\|metrics\|traces\|deployments` | Telemetry of the incident's stream |
| GET | `/incidents/{id}/investigations` | Investigations for the incident |
| POST | `/incidents/{id}/investigations` | Run an investigation (SSE stream; `?stream=false` → JSON `{ report }`) |
| GET | `/incidents/{id}/remediations` | Remediation actions |

### Investigation stream

`POST /api/incidents/INC-1011/investigations` returns `text/event-stream`. Each event is emitted by the engine as the work happens:

```
event: started      data: {"type":"started","investigationId":"inv_…","steps":[…10 pending steps…]}
event: step         data: {"type":"step","step":{"key":"metrics","status":"running",…}}
event: finding      data: {"type":"finding","finding":{"id":"F-MET-3","source":"metrics",…}}
event: step         data: {"type":"step","step":{"key":"metrics","status":"completed","durationMs":1,"recordsExamined":1430,…}}
event: hypotheses   data: {"type":"hypotheses","hypotheses":[…]}
event: report       data: {"type":"report","report":{…InvestigationReport…}}
```

`curl -N -X POST http://127.0.0.1:8787/api/incidents/INC-1011/investigations`

## Investigations (history)

| Method | Path | Purpose |
|---|---|---|
| GET | `/investigations?q=&engine=ai-assisted\|rule-based&matched=true\|false` | History with ground-truth match flag |
| GET | `/investigations/{id}` | Full report (findings, steps, hypotheses, timeline, remediations, evaluation) |

## Remediation (human-in-the-loop)

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/remediations/{id}/approve` | `{ approver, confirm }` | `confirm` must equal the action id |
| POST | `/remediations/{id}/reject` | `{ actor, reason? }` | |
| POST | `/remediations/{id}/execute` | `{ actor }` | Only from `approved`. **Simulated** — no command is run |

## Telemetry explorer

| Method | Path |
|---|---|
| GET | `/telemetry/streams` — one stream per scenario replay |
| GET | `/telemetry/logs?run=&service=&level=&q=&from=&to=&limit=&offset=` |
| GET | `/telemetry/metrics?run=(required)&service=&metric=` |
| GET | `/telemetry/traces?run=&service=&status=ok\|error&limit=` |
| GET | `/telemetry/traces/{traceId}` |
| GET | `/telemetry/deployments?run=&service=&limit=` |

## Scenarios

| Method | Path | Notes |
|---|---|---|
| GET | `/scenarios` | `db-latency-spike`, `bad-deploy`, `cache-failure` |
| POST | `/scenarios/{key}/trigger` | `{ seed? }` → generates telemetry, runs monitors, opens incident. 30/hour global limit |

## Admin

| Method | Path | Notes |
|---|---|---|
| POST | `/admin/reset` | `Authorization: Bearer <ADMIN_TOKEN>`. Deletes all data. 403 when the secret is unset |
