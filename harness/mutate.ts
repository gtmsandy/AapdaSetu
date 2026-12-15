/**
 * Blind mutation harness. SEPARATE from the SentinelQA engine (../src):
 *   - the harness switches one mutation on in the isolated QA stack (docker-compose.qa.yml),
 *   - runs the unchanged engine as a child process under an opaque run label, with an
 *     environment scrubbed of every *MUTATION* variable,
 *   - only afterwards maps label -> mutation and computes detection.
 * The engine never sees the mutation id (see src/selfcheck.ts).
 *
 *   npx tsx harness/mutate.ts [--only id1,id2] [--skip SQ-12]
 * Output: artifacts/mutation-<time>/mutation-report.{json,md}
 */
import { execSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const SQA = resolve(import.meta.dirname, '..');
const COMPOSE = `docker compose -p aapda-qa --env-file qa.env -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.qa.yml`;
const args = process.argv.slice(2);
const opt = (k: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : undefined);

/** Mutation ids are read from the application's mutation modules (harness only). */
function ids(file: string, name: string): string[] {
  const src = readFileSync(join(ROOT, file), 'utf8');
  const block = src.slice(src.indexOf(name)).split('] as const')[0];
  return [...block.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
}
const ALL = [...ids('backend/src/mutations.ts', 'BACKEND_MUTATIONS'), ...ids('frontend/src/aapda/mutations.ts', 'FRONTEND_MUTATIONS')];
const list = opt('only') ? opt('only')!.split(',') : ALL;
const skip = opt('skip') ?? 'SQ-12';

// One user of the QA stack at a time: a demo switch in another terminal during a blind run would
// change the active bug under a running label (that happened once; the run was discarded).
const LOCK = '/tmp/aapda-qa-stack.lock';
if (existsSync(LOCK)) {
  const pid = Number(readFileSync(LOCK, 'utf8'));
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { /* stale */ }
  if (alive) { console.error(`QA stack is in use by a mutation run (pid ${pid}); wait for it or stop it.`); process.exit(3); }
}
writeFileSync(LOCK, String(process.pid));
const unlock = () => { try { if (readFileSync(LOCK, 'utf8') === String(process.pid)) unlinkSync(LOCK); } catch { /* gone */ } };
process.on('exit', unlock);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => (unlock(), process.exit(130)));

const out = join(SQA, 'artifacts', `mutation-${new Date().toISOString().replace(/[:.]/g, '-')}`);
mkdirSync(out, { recursive: true });
const log = (m: string) => (console.log(m), writeFileSync(join(out, 'harness.log'), m + '\n', { flag: 'a' }));

async function healthy(ms = 180_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const h = (await (await fetch('http://localhost:4500/api/health')).json()) as any;
      const f = await fetch('http://localhost:4510/').then((r) => r.ok).catch(() => false);
      if (h.database === 'up' && h.simulator === 'connected' && h.video === 'up' && f) return true;
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function switchTo(mutation: string) {
  execSync(`${COMPOSE} up -d --no-deps --force-recreate backend frontend`, { cwd: ROOT, env: { ...process.env, AAPDA_MUTATION: mutation }, stdio: 'pipe' });
  if (!(await healthy())) throw new Error('QA stack not healthy after switch');
  await new Promise((r) => setTimeout(r, 8000)); // drones and video settle
  // Confirm the switch took effect (harness-side only).
  const be = execSync(`${COMPOSE} exec -T backend printenv AAPDA_MUTATION || true`, { cwd: ROOT }).toString().trim();
  const fe = execSync(`${COMPOSE} exec -T frontend printenv VITE_AAPDA_MUTATION || true`, { cwd: ROOT }).toString().trim();
  return { be, fe };
}

function runEngine(label: string) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/MUTATION/i.test(k)) env[k] = v;
  const r = spawnSync('npx', ['tsx', 'src/cli.ts', 'run', '--suite', 'regression', '--skip', skip, '--label', label], { cwd: SQA, env, encoding: 'utf8', timeout: 20 * 60_000 });
  const dir = readdirSync(join(SQA, 'artifacts')).filter((d) => d.endsWith(`-${label}`)).sort().pop();
  const report = dir ? JSON.parse(readFileSync(join(SQA, 'artifacts', dir, 'report.json'), 'utf8')) : null;
  return { exit: r.status, stdout: r.stdout, report, dir };
}

type Row = { mutation: string; label: string; active: string; detected: boolean | null; failedScenarios: string[]; failedChecks: string[]; inconclusive: string[]; minutes: number };
const rows: Row[] = [];
const labelMap: Record<string, string> = {};

log(`Mutations: ${list.join(', ')} (engine skips ${skip})`);
for (const m of ['(none)', ...list]) {
  const label = `run-${randomBytes(4).toString('hex')}`;
  labelMap[label] = m;
  const t0 = Date.now();
  try {
    const act = await switchTo(m === '(none)' ? '' : m);
    log(`\n== ${label} :: ${m} (backend=${act.be || '-'} frontend=${act.fe || '-'})`);
    const r = runEngine(label);
    const res = (r.report?.results ?? []) as any[];
    const failed = res.filter((x) => x.outcome === 'fail');
    const row: Row = {
      mutation: m,
      label,
      active: m === '(none)' ? 'baseline' : act.be === m || act.fe === m ? 'yes' : 'NOT ACTIVE',
      detected: r.report ? failed.length > 0 : null,
      failedScenarios: failed.map((x) => x.id),
      failedChecks: failed.flatMap((x) => x.attempts[0].checks.filter((c: any) => !c.pass).map((c: any) => `${x.id}: ${c.what} (expected ${c.expected}, observed ${c.observed})`)),
      inconclusive: res.filter((x) => ['inconclusive', 'infra', 'flaky'].includes(x.outcome)).map((x) => `${x.id}:${x.outcome}`),
      minutes: Math.round((Date.now() - t0) / 6000) / 10,
    };
    rows.push(row);
    log(`   ${row.detected ? 'DETECTED' : row.detected === false ? 'survived' : 'NO REPORT'} by ${row.failedScenarios.join(', ') || '-'} ${row.inconclusive.length ? `(not clean: ${row.inconclusive.join(', ')})` : ''}`);
    for (const c of row.failedChecks) log(`     ✘ ${c}`);
  } catch (e) {
    rows.push({ mutation: m, label, active: 'error', detected: null, failedScenarios: [], failedChecks: [(e as Error).message], inconclusive: [], minutes: 0 });
    log(`   ERROR ${(e as Error).message}`);
  }
  writeFileSync(join(out, 'mutation-report.json'), JSON.stringify({ labelMap, rows }, null, 2));
}
await switchTo('').catch(() => undefined);
log('\nQA stack restored to no mutation.');

const base = rows.find((r) => r.mutation === '(none)');
const muts = rows.filter((r) => r.mutation !== '(none)' && r.active === 'yes');
const det = muts.filter((r) => r.detected).length;
const md = [
  `# Blind mutation run`,
  ``,
  `Engine: SentinelQA regression suite (skipping ${skip}), run with opaque labels; mapping applied after each run.`,
  `Baseline (no mutation): ${base?.detected ? `**FAILED** (${base.failedScenarios.join(', ')}) — false positives present` : base?.detected === false ? 'all scenarios passed (no false positives)' : 'no result'}.`,
  ``,
  `**Detected ${det} of ${muts.length} active mutations (${muts.length ? Math.round((det / muts.length) * 100) : 0}%).**`,
  ``,
  `| Mutation | Run label | Active | Result | Caught by | Not clean |`,
  `|---|---|---|---|---|---|`,
  ...rows.map((r) => `| ${r.mutation} | ${r.label} | ${r.active} | ${r.detected ? 'detected' : r.detected === false ? '**survived**' : 'no result'} | ${r.failedScenarios.join(', ')} | ${r.inconclusive.join(', ')} |`),
  ``,
  `## Failed checks per mutation`,
  ...rows.filter((r) => r.failedChecks.length).flatMap((r) => [`### ${r.mutation}`, ...r.failedChecks.map((c) => `- ${c}`)]),
].join('\n');
writeFileSync(join(out, 'mutation-report.md'), md);
log(`\n${md}\n\nreport: ${out}/mutation-report.md`);
