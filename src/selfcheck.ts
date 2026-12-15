/**
 * Blindness check: SentinelQA's engine must not know which application mutation is
 * active. Fails if any engine file mentions the mutation switches, the mutation
 * modules, or imports application source. The harness (../harness) is excluded: it is
 * the only part allowed to switch mutations, and it never feeds them to the engine.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FORBIDDEN = [/AAPDA_MUTATION/i, /MUTATIONS_ENABLED/i, /mutations\.(ts|js)/i, /\bmutant\s*\(/, /from ['"]\.\.\/\.\.\/(backend|frontend|protocol)/, /docker\s+compose/i];
const dir = join(import.meta.dirname);
let bad = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'selfcheck.ts')) {
  const lines = readFileSync(join(dir, f), 'utf8').split('\n');
  lines.forEach((l, i) => {
    for (const re of FORBIDDEN) if (re.test(l)) (bad++, console.log(`✘ src/${f}:${i + 1} matches ${re}: ${l.trim()}`));
  });
}
const envKeys = Object.keys(process.env).filter((k) => /MUTATION/i.test(k));
if (envKeys.length) (bad++, console.log(`✘ engine process environment contains ${envKeys.join(', ')}`));
console.log(bad ? `selfcheck FAILED (${bad})` : 'selfcheck ok: engine has no reference to mutation switches or application source');
process.exit(bad ? 1 : 0);
