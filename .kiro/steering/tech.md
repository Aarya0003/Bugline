---
inclusion: always
---

# Technology

| Layer | Choice | Notes |
|---|---|---|
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS v4 | React Router 8, TanStack Query 5, Recharts 3, lucide-react, self-hosted IBM Plex |
| Backend | Cloudflare Workers + Hono 4 | One Worker serves `/api/*`; static assets via Workers Static Assets (`run_worker_first: ["/api/*"]`, SPA fallback) |
| Persistence | Cloudflare D1 (SQLite) | Schema in `migrations/`; timestamps are integer milliseconds |
| AI | Cloudflare Workers AI (`AI` binding) | Default model `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, JSON-schema output, bounded influence |
| Validation | zod 4 | Every query string and body is parsed with a schema (`worker/src/lib/http.ts`) |
| Tests | Vitest 5 | D1 shim over `node:sqlite` runs the real migration; no network |

## Commands
- `npm run dev` — Vite (5173) + `wrangler dev --env local` (8787, no AI binding, no login needed)
- `npm run dev:api:ai` — same API with the remote Workers AI binding (requires `wrangler login`)
- `npm test` · `npm run typecheck` · `npm run eval` (ground-truth evaluation, 25 seeds per scenario)
- `npm run deploy` — build, apply remote D1 migrations, `wrangler deploy`

## Constraints
- Keep per-request CPU small (free-plan friendly): seeding is incremental (`POST /api/bootstrap`, two scenario replays per call); scenario generation + investigation costs ~2 ms CPU.
- D1 allows at most 100 bound parameters per statement — use `bulkInsert()` in `worker/src/db/repo.ts`.
- `Date.now()` does not advance during synchronous CPU work in Workers; step durations for pure-CPU steps can legitimately read `<1 ms`.
- No secrets in code or `wrangler.jsonc`. `ADMIN_TOKEN` is a Worker secret; local values go in `.dev.vars` (git-ignored).
