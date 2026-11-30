---
inclusion: always
---

# Product: TraceMind

TraceMind is an incident investigation platform. Monitoring tells engineers *that* something broke; TraceMind explains *why*, by correlating logs, metrics, distributed traces, deployment events and the service dependency graph, then ranking evidence-backed root-cause hypotheses.

## Users
- On-call engineers who need a defensible root cause within minutes.
- Incident commanders who need status, blast radius and a timeline.
- Hackathon judges evaluating the end-to-end flow in under five minutes.

## Non-negotiable product principles
1. **Evidence before claims.** Every hypothesis cites findings (`F-MET-3`, `F-LOG-1`, …) that exist in the report. No finding, no claim.
2. **Honest engines.** The UI and API always say whether a report is `ai-assisted` (Workers AI reviewed it) or `rule-based`. Rule-based output is never presented as AI output.
3. **Show the real work.** Investigation progress events correspond to engine steps that actually ran, with real durations and record counts. No decorative progress bars.
4. **Humans own remediation.** Proposals need a named approver who types the action id. Execution is simulated; commands are previews only.
5. **Simulated means labelled.** Demo telemetry comes from scenario simulators and is labelled as simulated everywhere.

## Primary flow (must always work)
Replay scenario → monitors open an incident → *Investigate incident* → streamed steps, findings, ranked hypotheses, correlated timeline → approve and execute a simulated remediation → incident mitigated → history shows the report with its ground-truth evaluation.
