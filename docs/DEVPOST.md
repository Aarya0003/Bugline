# Kiroween 2026 submission kit — Bugline

> Product renamed from TraceMind to Bugline on 1 Dec 2026. The live URL and the repository still use the old `tracemind` / `TraceMind` name.

Copy each section into the matching Devpost field. Fill in the **[brackets]** yourself; the Kiro section must describe what *you* actually did in Kiro.

## Links
- **Live app:** https://tracemind.tracemind.workers.dev
- **Repository:** https://github.com/Aarya0003/TraceMind (MIT, `.kiro/` at the root)
- **Demo video:** [paste your YouTube link after uploading]

## Tagline (one line)
AI-assisted incident investigation: Bugline tells you *why* production broke, with evidence for and against every hypothesis.

## Inspiration
At 3 AM, alerts tell you *that* checkout is failing, not *why*. Engineers jump between dashboards, log search, trace viewers and deploy history, lining up timestamps by hand. We wanted a tool that runs that investigation systematically and shows its work, without ever taking the fix out of human hands.

## What it does
- Monitors open incidents from telemetry (symptom-first titles, impact-based severity).
- **Investigate incident** streams 10 real engine steps: Metrics, Log, Trace, Deployment and Dependency investigators, an Event Correlator, a Root Cause Synthesizer, an AI Analyst (Cloudflare Workers AI) and a Remediation Planner.
- Ranked hypotheses cite findings for **and against** each claim; alternatives that were checked are listed as ruled out; a correlated timeline lines up every telemetry source.
- Workers AI (Llama 3.3 70B) reviews the evidence and may adjust confidence by at most ±15 points, citing finding ids. If AI is unavailable, the report says "rule-based".
- Remediation (rollback, kill query, cache failover…) needs a named approver who types the action id; execution is simulated.
- Three reproducible scenarios with known ground truth and decoys: database latency spike, faulty deployment, cache failure. The engine never sees the answer; it scores 100% top-1 across 600 seeded replays.

## How we built it
One Cloudflare Worker (Hono) serves the API and the React 19 + Tailwind v4 app through Workers Static Assets. Cloudflare D1 stores incidents, telemetry, investigations and remediation actions; Workers AI runs the review step. Investigations stream over Server-Sent Events straight from the engine. Vitest covers the engine, the AI integration (mocked), and the API end to end against real SQLite.

## How we used Kiro
[Write this from your own Kiro session. Be specific and truthful. Examples of what to describe if you did them:]
- **Specs:** [which spec you created/ran in Kiro, e.g. "used Kiro's requirements-first spec workflow to add the X scenario; Kiro generated requirements.md (EARS), design.md and tasks.md, and I executed the tasks with Kiro's agent"].
- **Steering:** the repo's steering files (`product`, `tech`, `structure`, `security` always-on; `investigation-engine`, `testing` on file match) [how they shaped Kiro's output].
- **Hooks:** `engine-tests-on-save` and `ground-truth-eval-on-scenario-save` re-run tests and the accuracy evaluation on save; `verify-before-stop` makes the agent report real results; `block-env-file-writes` asks before touching secrets files. [Which ones fired during your work and what they caught.]
- **Custom agents:** `investigation-engineer`, `scenario-author`, `security-reviewer` [which you used and for what].
- **MCP:** Cloudflare docs server in `.kiro/settings/mcp.json` [if you used it].
- Initial implementation was also assisted by Claude Code; [say how you split the work].

## Challenges
- Making the AI useful without letting it invent claims: the model only sees finding ids, adjustments are clamped and citations validated.
- Decoys: an unrelated config change right before a database incident, an older deploy during a bad-deploy incident, and a database that *looks* guilty in a cache failure (its load tripled after the cache died).
- Keeping per-request CPU tiny for the Workers free plan (incremental demo seeding).

## Accomplishments
- 100% top-1 root cause on 3 scenarios × 200 seeds; 50/50 tests passing.
- Honest UI: every report is labelled AI-assisted or rule-based; every remediation is labelled simulated.

## What's next
OpenTelemetry ingestion and real backends (Prometheus, Loki, Tempo), learning weights from post-mortems, Slack/PagerDuty updates, and real remediation adapters behind Cloudflare Access.

## Built with
cloudflare-workers, cloudflare-d1, workers-ai, hono, react, typescript, vite, tailwindcss, zod, vitest, kiro

## For judges (private field)
No login needed. All telemetry is simulated. Suggested path: Replay incident → Faulty deployment → Investigate incident → expand hypothesis #1 → approve the rollback by typing its id → Execute in simulation.
