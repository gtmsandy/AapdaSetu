/** JSON + self-contained HTML report. Coverage is computed from scenarios that actually ran. */
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CATEGORIES, MOMENTS, REQUIREMENTS } from './registry.js';
import type { ScenarioResult } from './runner.js';

export interface Report {
  label: string;
  suite: string;
  startedAt: string;
  finishedAt: string;
  target: string;
  seed?: number;
  results: ScenarioResult[];
  exploration?: unknown;
  summary: {
    scenarios: number;
    pass: number;
    fail: number;
    flaky: number;
    infra: number;
    inconclusive: number;
    checks: number;
    checksFailed: number;
    coverage: { requirements: string; categories: string; moments: string; missingMoments: string[]; missingCategories: string[] };
    metrics: Record<string, { n: number; min: number; median: number; max: number; unit: string }>;
  };
}

export function summarise(results: ScenarioResult[]): Report['summary'] {
  const ran = results.filter((r) => r.outcome !== 'infra');
  const cov = (key: 'requirements' | 'categories' | 'moments', all: string[]) => {
    const got = new Set(ran.flatMap((r) => r[key]));
    return { n: all.filter((x) => got.has(x)).length, of: all.length, missing: all.filter((x) => !got.has(x)) };
  };
  const rq = cov('requirements', Object.keys(REQUIREMENTS));
  const ct = cov('categories', Object.keys(CATEGORIES));
  const mo = cov('moments', Object.keys(MOMENTS));
  const all = results.flatMap((r) => r.attempts[r.attempts.length - 1].metrics);
  const metrics: Report['summary']['metrics'] = {};
  for (const name of new Set(all.map((m) => m.name))) {
    const v = all.filter((m) => m.name === name && Number.isFinite(m.value)).map((m) => m.value).sort((a, b) => a - b);
    if (!v.length) continue;
    metrics[name] = { n: v.length, min: v[0], median: v[Math.floor(v.length / 2)], max: v[v.length - 1], unit: all.find((m) => m.name === name)!.unit };
  }
  const checks = results.flatMap((r) => r.attempts[0].checks);
  const count = (o: string) => results.filter((r) => r.outcome === o).length;
  return {
    scenarios: results.length,
    pass: count('pass'),
    fail: count('fail'),
    flaky: count('flaky'),
    infra: count('infra'),
    inconclusive: count('inconclusive'),
    checks: checks.length,
    checksFailed: checks.filter((c) => !c.pass).length,
    coverage: { requirements: `${rq.n}/${rq.of}`, categories: `${ct.n}/${ct.of}`, moments: `${mo.n}/${mo.of}`, missingMoments: mo.missing, missingCategories: ct.missing },
    metrics,
  };
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function writeReport(dir: string, r: Report) {
  writeFileSync(join(dir, 'report.json'), JSON.stringify(r, null, 2));
  const s = r.summary;
  const badge = (o: string) => `<span class="b b-${o}">${o.toUpperCase()}</span>`;
  const rows = r.results
    .map((x) => {
      const a = x.attempts[0];
      const checks = x.attempts
        .map(
          (at, i) => `<h4>Attempt ${i + 1}: ${badge(at.outcome)} ${(at.ms / 1000).toFixed(1)} s ${at.error ? `<code>${esc(at.error)}</code>` : ''}</h4>
          <table><tr><th></th><th>Oracle</th><th>Req</th><th>Check</th><th>Expected</th><th>Observed</th></tr>
          ${at.checks.map((c) => `<tr class="${c.pass ? '' : 'bad'}"><td>${c.pass ? '✔' : '✘'}</td><td>${esc(c.oracle)}</td><td>${esc(c.requirement)}</td><td>${esc(c.what)}</td><td>${esc(c.expected)}</td><td>${esc(c.observed)}</td></tr>`).join('')}
          </table>
          ${at.artifacts.length ? `<p>Artifacts: ${at.artifacts.map((p) => `<a href="${esc(relative(dir, p))}">${esc(relative(dir, p))}</a>`).join(' · ')}</p>` : ''}
          <details><summary>Steps (${at.steps.length})</summary><ol>${at.steps.map((st) => `<li><code>${esc(st.at.slice(11, 23))}</code> <b>${esc(st.actor)}</b> ${esc(st.action)}</li>`).join('')}</ol></details>`
        )
        .join('');
      return `<details class="sc" ${x.outcome !== 'pass' ? 'open' : ''}><summary>${badge(x.outcome)} <b>${esc(x.id)}</b> ${esc(x.title)} <span class="m">${a.checks.filter((c) => c.pass).length}/${a.checks.length} checks · ${esc(x.requirements.join(' '))}</span></summary>${checks}</details>`;
    })
    .join('\n');
  const metrics = Object.entries(s.metrics)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.n}</td><td>${v.min}</td><td>${v.median}</td><td>${v.max}</td><td>${esc(v.unit)}</td></tr>`)
    .join('');
  const html = `<!doctype html><meta charset="utf-8"><title>SentinelQA ${esc(r.label)}</title>
<style>body{font:14px/1.45 system-ui,sans-serif;margin:24px auto;max-width:1200px;color:#1b1b1b;padding:0 16px}h1{margin:0}table{border-collapse:collapse;width:100%;margin:6px 0}td,th{border-bottom:1px solid #e4e4e4;padding:4px 6px;text-align:left;vertical-align:top}tr.bad td{background:#fde8e8}.b{font:700 11px monospace;padding:2px 6px;border-radius:4px;color:#fff}.b-pass{background:#1f7a3a}.b-fail{background:#b3261e}.b-flaky{background:#b26a00}.b-infra,.b-inconclusive{background:#666}.sc{border:1px solid #ddd;border-radius:8px;padding:8px 12px;margin:8px 0}.m{color:#666;font-size:12px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:16px 0}.k{border:1px solid #ddd;border-radius:8px;padding:10px}.k b{display:block;font-size:22px}code{font-size:12px}</style>
<h1>SentinelQA report</h1><p class="m">${esc(r.label)} · suite <b>${esc(r.suite)}</b> · target ${esc(r.target)} · ${esc(r.startedAt)} → ${esc(r.finishedAt)}${r.seed !== undefined ? ` · seed ${r.seed}` : ''}</p>
<div class="grid"><div class="k"><b>${s.pass}/${s.scenarios}</b>scenarios passed</div><div class="k"><b>${s.fail}</b>failed (app defect)</div><div class="k"><b>${s.flaky}</b>flaky</div><div class="k"><b>${s.infra + s.inconclusive}</b>infra / inconclusive</div><div class="k"><b>${s.checks - s.checksFailed}/${s.checks}</b>checks passed (first attempt)</div><div class="k"><b>${s.coverage.requirements}</b>requirements exercised</div><div class="k"><b>${s.coverage.categories}</b>test categories</div><div class="k"><b>${s.coverage.moments}</b>§6 moments</div></div>
${s.coverage.missingMoments.length ? `<p class="m">Moments not exercised by this run: ${esc(s.coverage.missingMoments.join(', '))}</p>` : ''}
${s.coverage.missingCategories.length ? `<p class="m">Categories not exercised by this run: ${esc(s.coverage.missingCategories.join(', '))}</p>` : ''}
<h2>Scenarios</h2>${rows}
${r.exploration ? `<h2>Exploration</h2><pre>${esc(JSON.stringify(r.exploration, null, 2))}</pre>` : ''}
<h2>Measured on this run</h2><p class="m">Localhost, single machine; not a field measurement.</p><table><tr><th>Metric</th><th>n</th><th>min</th><th>median</th><th>max</th><th>unit</th></tr>${metrics}</table>`;
  writeFileSync(join(dir, 'report.html'), html);
}
