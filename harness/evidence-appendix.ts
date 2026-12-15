/**
 * Prints every check of a SentinelQA report grouped by requirement, as Markdown.
 * Used to build the evidence appendix of FINAL_COMPLIANCE_AUDIT.md from a real run
 * (nothing is typed by hand). Usage: npx tsx harness/evidence-appendix.ts <report.json>
 */
import { readFileSync } from 'node:fs';
import { REQUIREMENTS, MOMENTS } from '../src/registry.js';

const file = process.argv[2];
if (!file) { console.error('usage: evidence-appendix.ts <report.json>'); process.exit(2); }
const r = JSON.parse(readFileSync(file, 'utf8'));
type Row = { sq: string; what: string; expected: string; observed: string; pass: boolean; oracle: string };
const byReq = new Map<string, Row[]>();
const momentBy = new Map<string, string[]>();
for (const res of r.results) {
  const att = res.attempts[res.attempts.length - 1];
  for (const c of att.checks ?? []) {
    const k = c.requirement ?? '(none)';
    if (!byReq.has(k)) byReq.set(k, []);
    byReq.get(k)!.push({ sq: res.id.slice(0, 5), what: c.what, expected: String(c.expected), observed: String(c.observed), pass: !!c.pass, oracle: c.oracle });
  }
  for (const m of res.moments ?? []) { if (!momentBy.has(m)) momentBy.set(m, []); momentBy.get(m)!.push(`${res.id.slice(0, 5)} ${res.outcome}`); }
}
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ').slice(0, 160);
console.log(`Source: \`${file.replace(/^.*sentinelqa\//, 'sentinelqa/')}\` (label \`${r.label}\`, suite ${r.suite}, ${r.startedAt} → ${r.finishedAt}).\n`);
const keys = [...byReq.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
for (const k of keys) {
  console.log(`#### ${k} — ${REQUIREMENTS[k] ?? ''}\n`);
  console.log('| Scenario | Check | Oracle | Expected | Observed | Result |\n|---|---|---|---|---|---|');
  for (const x of byReq.get(k)!) console.log(`| ${x.sq} | ${esc(x.what)} | ${x.oracle} | ${esc(x.expected)} | ${esc(x.observed)} | ${x.pass ? 'pass' : '**FAIL**'} |`);
  console.log('');
}
console.log('#### Moments → scenarios that ran them\n\n| Moment | Scenarios (outcome) |\n|---|---|');
for (const m of Object.keys(MOMENTS)) console.log(`| ${m} ${MOMENTS[m]} | ${(momentBy.get(m) ?? ['—']).join(', ')} |`);
