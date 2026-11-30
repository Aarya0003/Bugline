# Deploying TraceMind to Cloudflare

TraceMind deploys as **one Cloudflare Worker** that serves the API and the React SPA (Workers Static Assets), backed by **D1** and optionally **Workers AI**. Everything used here is available on the Workers free plan.

## Prerequisites

- Node.js 22+ (developed on Node 24) and npm
- A Cloudflare account
- `npx wrangler login` (opens a browser), or a `CLOUDFLARE_API_TOKEN` with *Workers Scripts:Edit*, *D1:Edit* and *Workers AI:Read* permissions

## 1. Create the D1 database

```bash
npx wrangler d1 create tracemind
```

Copy the printed `database_id` into the top-level `d1_databases` entry in `wrangler.jsonc` (replace `00000000-0000-0000-0000-000000000000`). The `env.local` block can keep the placeholder; it is only used for local development.

## 2. Apply migrations and set secrets

```bash
npx wrangler d1 migrations apply tracemind --remote
# Optional: enables POST /api/admin/reset. Use a long random value.
npx wrangler secret put ADMIN_TOKEN
```

## 3. Build and deploy

```bash
npm run build
npx wrangler deploy
```

`npm run deploy` runs build → remote migrations → deploy in one go. Wrangler prints the `*.workers.dev` URL.

## 4. Verify

```bash
URL=https://tracemind.<your-subdomain>.workers.dev
curl -s $URL/api/health                       # db: true, ai.enabled: true
for i in 1 2 3 4 5 6 7; do curl -s -X POST $URL/api/bootstrap; echo; done   # until "done":true
curl -s $URL/api/overview | head -c 300
```

Then open the URL, pick an open incident and click **Investigate incident**. With Workers AI available the report header reads *AI-assisted · @cf/meta/llama-3.3-70b-instruct-fp8-fast*.

## Configuration

| Name | Kind | Default | Purpose |
|---|---|---|---|
| `DB` | D1 binding | — | Persistence |
| `AI` | Workers AI binding | — | AI Analyst step. Optional |
| `AI_MODEL` | var | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Model id |
| `AI_ENABLED` | var | `true` | `false` forces the rule-based engine |
| `APP_ENV` | var | `production` | Shown in Settings |
| `ADMIN_TOKEN` | **secret** | unset | Enables `/api/admin/reset` |

## Costs and limits

- Workers free plan: per-request CPU is small (scenario replay + investigation ≈ 2 ms CPU measured in Node; seeding is split across requests).
- D1 free plan: each scenario replay writes ≈ 330 rows. Replays are limited to 30/hour and old replays are pruned beyond 40.
- Workers AI free allocation: one model call per interactive investigation (~1.5k input tokens, ≤1.2k output tokens). Seeded history uses the rule-based engine.

## Locking it down

The demo has no user authentication. For anything beyond a demo, put the Worker behind **Cloudflare Access** (Zero Trust → Access → Applications → self-hosted → your workers.dev or custom domain).
