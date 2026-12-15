/**
 * Runs scenarios with evidence, screenshots, traces on failure, a single retry for
 * non-assertion errors (first attempt kept), and outcome classification:
 *   pass         every check passed
 *   fail         at least one oracle check failed  -> application defect
 *   infra        the stack/browser was not healthy  -> not an application verdict
 *   inconclusive an action could not be completed twice with a healthy stack
 *   flaky        attempt 1 errored, attempt 2 passed (both kept)
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { World } from './actors.js';
import { cfg } from './config.js';
import { Evidence, InfraError, type Check, type Metric } from './evidence.js';
import type { Scenario } from './scenarios.js';
import { clearFaults, health } from './truth.js';

export interface Attempt {
  outcome: 'pass' | 'fail' | 'infra' | 'inconclusive';
  error?: string;
  checks: Check[];
  steps: Evidence['steps'];
  metrics: Metric[];
  ms: number;
  artifacts: string[];
}
export interface ScenarioResult {
  id: string;
  title: string;
  requirements: string[];
  categories: string[];
  moments: string[];
  outcome: 'pass' | 'fail' | 'infra' | 'inconclusive' | 'flaky';
  attempts: Attempt[];
}

async function attempt(s: Scenario, dir: string, n: number): Promise<Attempt> {
  const ev = new Evidence();
  const adir = join(dir, s.id, `attempt-${n}`);
  mkdirSync(adir, { recursive: true });
  ev.notes.push(adir);
  const t0 = Date.now();
  const h = await health();
  if (!h.ok) return { outcome: 'infra', error: `stack not healthy: ${JSON.stringify(h.body)}`, checks: [], steps: [], metrics: [], ms: 0, artifacts: [] };
  const w = new World(ev, adir);
  let error: string | undefined;
  let infra = false;
  try {
    await w.start();
    await s.run(w, ev);
  } catch (e) {
    error = (e as Error).message.split('\n').slice(0, 4).join(' ');
    infra = e instanceof InfraError || !(await health()).ok;
  }
  const failed = ev.failed.length > 0 || !!error;
  const artifacts: string[] = [];
  if (failed) {
    for (const a of w.actors) {
      const p = join(adir, `screen-${a.name.replace(/\W+/g, '_')}.png`);
      if (await a.page.screenshot({ path: p, fullPage: false }).then(() => true).catch(() => false)) artifacts.push(p);
    }
  }
  await w.stop(failed, adir);
  if (failed) for (const a of w.actors) artifacts.push(join(adir, `trace-${a.name}.zip`));
  await clearFaults();
  const outcome: Attempt['outcome'] = ev.failed.length ? 'fail' : error ? (infra ? 'infra' : 'inconclusive') : 'pass';
  return { outcome, error, checks: ev.checks, steps: ev.steps, metrics: ev.metrics, ms: Date.now() - t0, artifacts };
}

export async function runScenario(s: Scenario, dir: string, log: (m: string) => void): Promise<ScenarioResult> {
  const attempts: Attempt[] = [];
  const a1 = await attempt(s, dir, 1);
  attempts.push(a1);
  let outcome: ScenarioResult['outcome'] = a1.outcome;
  // Retry only when no oracle failed: a failed check is a finding and is never retried away.
  if (a1.outcome === 'inconclusive' || a1.outcome === 'infra') {
    log(`  ${s.id}: attempt 1 ${a1.outcome} (${a1.error}); retrying once`);
    const a2 = await attempt(s, dir, 2);
    attempts.push(a2);
    outcome = a2.outcome === 'pass' ? 'flaky' : a2.outcome;
  }
  return { id: s.id, title: s.title, requirements: s.requirements, categories: s.categories, moments: s.moments, outcome, attempts };
}

export function runDir(label: string) {
  const d = join(cfg.artifacts, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}`);
  mkdirSync(d, { recursive: true });
  return d;
}
