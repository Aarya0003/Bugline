/**
 * Ground-truth evaluation of the rule-based investigation engine.
 * Replays every scenario with N different seeds and checks whether the top-ranked hypothesis
 * matches the known root cause (category + service).
 *
 *   npm run eval            # 25 seeds per scenario
 *   npm run eval -- 100     # 100 seeds per scenario
 *   npm run eval -- 5 -v    # verbose: print hypotheses
 */
import { investigate } from "../worker/src/investigation/engine";
import { SCENARIO_KEYS } from "../worker/src/simulation/scenarios";
import { simulateIncident, toInvestigationInput } from "../worker/src/simulation/pipeline";

const seeds = Number(process.argv[2] ?? 25);
const verbose = process.argv.includes("-v");
const anchor = Date.UTC(2026, 10, 30, 12, 0, 0);
let failures = 0;

for (const scenario of SCENARIO_KEYS) {
  let top1 = 0;
  let found = 0;
  const conf: number[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const sim = simulateIncident(scenario, `eval-${scenario}-${seed}`, seed * 7919, anchor);
    const report = await investigate({ investigationId: "eval", incidentId: "INC-EVAL", loadInput: async () => toInvestigationInput(sim), groundTruth: sim.groundTruth, aiUnavailableReason: "eval: rule-based" });
    const ev = report.evaluation!;
    if (ev.topMatched) top1++;
    else {
      failures++;
      console.log(`  ✗ ${scenario} seed=${seed}: top=${report.hypotheses[0]?.category}/${report.hypotheses[0]?.service} truth rank=${ev.rankOfTruth}`);
    }
    if (ev.rankOfTruth) found++;
    conf.push(report.hypotheses[0]?.confidence ?? 0);
    if (verbose && seed <= 2) {
      console.log(`\n[${scenario} seed=${seed}] ${sim.incident.title} — ${report.findings.length} findings`);
      for (const f of report.findings) console.log(`   ${f.id.padEnd(9)} ${f.kind.padEnd(26)} ${f.title}`);
      for (const h of report.hypotheses) console.log(`   #${h.rank} ${(h.confidence * 100).toFixed(0)}% score=${h.ruleScore} ${h.title}  +[${h.supportingEvidence.map((e) => e.findingId).join(",")}] -[${h.contradictoryEvidence.map((e) => e.findingId).join(",")}]`);
      for (const r of report.ruledOut) console.log(`   ruled out: ${r.title} — ${r.reason}`);
    }
  }
  const avg = conf.reduce((a, b) => a + b, 0) / conf.length;
  console.log(`${scenario.padEnd(18)} top-1 ${top1}/${seeds} (${((top1 / seeds) * 100).toFixed(0)}%)  in-list ${found}/${seeds}  mean top confidence ${(avg * 100).toFixed(0)}%`);
}
process.exit(failures ? 1 : 0);
