/**
 * Updates docs/01-requirements-matrix.md from an executed SentinelQA report (never by hand):
 *   npx tsx harness/update-matrix.ts artifacts/<run>/report.json
 * A row becomes "verified" only if every scenario tagging it passed in that run; a row tagged by a
 * failing scenario is marked "FAILING". Rows the run did not touch are left as they were.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const file = resolve(process.argv[2]);
const report = JSON.parse(readFileSync(file, 'utf8'));
const run = basename(dirname(file));
const CAT: Record<string, string> = {
  'L1-visual': 'Visual UI', 'L1-responsive': 'Responsive UI', 'L1-functional': 'Functional UI', 'L1-e2e': 'End-to-end workflow',
  'L2-api': 'API and data', 'L2-map': 'Map and geospatial', 'L2-video': 'Video and media', 'L2-telemetry': 'Telemetry',
  'L3-realtime': 'Real-time and multi-user', 'L3-state': 'State and persistence', 'L3-network': 'Network and recovery',
  'L3-performance': 'Performance', 'L3-longrun': 'Long-running use', 'L3-usability': 'Usability', 'L3-a11y': 'Accessibility',
  'L3-security': 'Security and permissions', 'L3-audit': 'Audit and history',
};
const by = new Map<string, { ids: string[]; ok: boolean }>();
for (const r of report.results) {
  const ok = r.outcome === 'pass' || r.outcome === 'flaky';
  for (const k of [...r.requirements, ...r.moments, ...r.categories.map((c: string) => CAT[c])]) {
    const e = by.get(k) ?? { ids: [], ok: true };
    e.ids.push(r.id.slice(0, 5));
    e.ok &&= ok;
    by.set(k, e);
  }
}
const path = resolve(import.meta.dirname, '../../docs/01-requirements-matrix.md');
let changed = 0;
const out = readFileSync(path, 'utf8')
  .split('\n')
  .map((line) => {
    if (!line.startsWith('| ')) return line;
    const cells = line.split('|');
    const key = cells[1].trim();
    const cat = cells[2]?.trim();
    const hit = by.get(key) ?? (/^L[123]$/.test(key) ? by.get(cat) : undefined);
    if (!hit) return line;
    const ev = `SentinelQA ${[...new Set(hit.ids)].join(', ')} ${hit.ok ? 'passed' : 'FAILED'} (run \`${run}\`)`;
    const last = cells.length - 2;
    const prev = cells[last].trim().replace(/\s*·?\s*SentinelQA [^|]*\(run `[^`]*`\)/, '').replace(/\s*·\s*SentinelQA scenario pending \(Phase 7\)/, '');
    cells[last] = hit.ok
      ? // A passing scenario promotes planned/built rows; "partial" and other notes stay as written (the gap is still real).
        ` ${/^(\*\*)?(verified|partial|implemented)/i.test(prev) ? prev : /^built/i.test(prev) ? `**verified** — ${prev.replace(/^built\s*[—-]?\s*/i, '')}` : '**verified**'} · ${ev} `
      : ` **FAILING** · ${ev} `;
    changed++;
    return cells.join('|');
  })
  .join('\n');
writeFileSync(path, out);
console.log(`updated ${changed} rows from ${run}`);
