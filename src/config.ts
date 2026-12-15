/**
 * Where the system under test lives. SentinelQA talks to it only as a user would
 * (browser) or as an external observer would (simulator control state, HTTP API with
 * an actor's own cookies). It never imports application code and never reads the
 * application's mutation switches (see selfcheck.ts).
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

function fromEnvFile(key: string): string | undefined {
  const f = resolve(import.meta.dirname, '../../qa.env');
  if (!existsSync(f)) return undefined;
  const line = readFileSync(f, 'utf8').split('\n').find((l) => l.startsWith(`${key}=`));
  return line?.slice(key.length + 1).trim();
}

export const cfg = {
  /** The web app as users open it. */
  base: process.env.SQA_BASE_URL ?? 'http://localhost:4510',
  /** Backend, used only for the simulator's own control state and environmental faults. */
  api: process.env.SQA_API_URL ?? 'http://localhost:4500',
  /** Test environment's owner key (QA stack only). */
  ownerKey: process.env.SQA_OWNER_KEY ?? fromEnvFile('OWNER_ACCESS_KEY') ?? '',
  artifacts: resolve(import.meta.dirname, '../artifacts'),
  headless: process.env.SQA_HEADED !== '1',
  /** Only for the local production-style check behind Caddy's self-signed localhost certificate. */
  insecureTls: process.env.SQA_INSECURE_TLS === '1',
  /** Bounded timeouts: every wait in SentinelQA is a condition with one of these limits. */
  t: { short: 5_000, normal: 15_000, long: 40_000 },
};
