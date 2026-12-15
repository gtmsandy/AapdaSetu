/**
 * sentinelqa run --suite smoke|regression|demo|perf|exploration [--only SQ-03] [--seed 7] [--steps 30]
 *                [--replay plan.json] [--label name]
 * Writes artifacts/<time>-<label>/report.{json,html}. Exit code 0 only when every scenario passed.
 */
import { World } from './actors.js';
import { cfg } from './config.js';
import { Evidence } from './evidence.js';
import { explore } from './explorer.js';
import { summarise, writeReport, type Report } from './report.js';
import { runDir, runScenario, type ScenarioResult } from './runner.js';
import { SCENARIOS } from './scenarios.js';
import { clearFaults } from './truth.js';

const args = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const suite = opt('suite', 'smoke')!;
const label = opt('label', suite)!;
const only = opt('only');
const skip = (opt('skip') ?? '').split(',').filter(Boolean);
const log = (m: string) => console.log(m);

const dir = runDir(label);
const startedAt = new Date().toISOString();
const results: ScenarioResult[] = [];
let exploration: unknown;
const seed = Number(opt('seed', '1'));
await clearFaults();

if (suite === 'exploration') {
  const ev = new Evidence();
  const w = new World(ev, dir);
  const t0 = Date.now();
  let error: string | undefined;
  try {
    await w.start();
    exploration = await explore(w, ev, { seed, length: Number(opt('steps', '30')), dir, replay: opt('replay') });
  } catch (e) {
    error = (e as Error).message.split('\n')[0];
  }
  await w.stop(ev.failed.length > 0, dir);
  const outcome = ev.failed.length ? 'fail' : error ? 'inconclusive' : 'pass';
  results.push({ id: `EX-seed-${seed}`, title: `Seeded exploration (seed ${seed})`, requirements: ['NFR-8.4c', 'FR-1.4', 'FR-4.3', 'FR-4.2'], categories: ['L3-realtime', 'L3-security', 'L3-state'], moments: [], outcome, attempts: [{ outcome, error, checks: ev.checks, steps: ev.steps, metrics: ev.metrics, ms: Date.now() - t0, artifacts: [] }] });
} else {
  const list = SCENARIOS.filter((s) => (only ? only.split(',').some((o) => s.id.startsWith(o)) : s.suites.includes(suite as 'smoke' | 'regression' | 'demo' | 'perf'))).filter((s) => !skip.some((k) => s.id.startsWith(k)));
  log(`SentinelQA ${suite}: ${list.length} scenarios against ${cfg.base}`);
  for (const s of list) {
    const r = await runScenario(s, dir, log);
    const a = r.attempts[r.attempts.length - 1];
    log(`  ${r.outcome.toUpperCase().padEnd(12)} ${s.id}  ${a.checks.filter((c) => c.pass).length}/${a.checks.length} checks  ${(a.ms / 1000).toFixed(0)} s`);
    for (const c of a.checks.filter((c) => !c.pass)) log(`      ✘ [${c.oracle}] ${c.what}: expected ${c.expected}, observed ${c.observed}`);
    if (a.error) log(`      ! ${a.error}`);
    results.push(r);
  }
}

const report: Report = { label, suite, startedAt, finishedAt: new Date().toISOString(), target: cfg.base, seed: suite === 'exploration' ? seed : undefined, results, exploration, summary: summarise(results) };
writeReport(dir, report);
const s = report.summary;
log(`\n${s.pass}/${s.scenarios} passed, ${s.fail} failed, ${s.flaky} flaky, ${s.infra} infra, ${s.inconclusive} inconclusive · checks ${s.checks - s.checksFailed}/${s.checks} · coverage req ${s.coverage.requirements}, categories ${s.coverage.categories}, moments ${s.coverage.moments}`);
log(`report: ${dir}/report.html`);
process.exit(s.pass + s.flaky === s.scenarios ? 0 : 1);
