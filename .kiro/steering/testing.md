---
inclusion: fileMatch
fileMatchPattern: ["tests/**", "vitest.config.ts", "scripts/**"]
---

# Testing rules

- `tests/helpers/d1.ts` provides a D1-compatible database over `node:sqlite` that applies every file in `migrations/`. Use it for API tests instead of mocking repositories.
- API tests call `worker.fetch(new Request(...), env, testCtx())` — the same entry point Cloudflare invokes.
- Investigation tests must assert against **ground truth** (category + service) across many seeds, not against snapshot text.
- AI behaviour is tested with a mocked `AiRunner`: bounded adjustments, discarded hallucinated citations, fallback on errors and malformed output.
- Report real results. Paste the actual `npm test` / `npm run eval` summary into docs/TESTING.md when it changes.
