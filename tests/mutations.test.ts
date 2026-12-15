import { afterEach, describe, expect, it, vi } from 'vitest';

/** Deliberate test bugs must be impossible to switch on in production. */
async function load(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
  return import('../src/mutations');
}

describe('mutation switches', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('are inert in production even with every flag set', async () => {
    const m = await load({ NODE_ENV: 'production', AAPDA_MUTATIONS_ENABLED: '1', AAPDA_MUTATION: 'group-leak' });
    for (const id of m.BACKEND_MUTATIONS) expect(m.mutant(id)).toBe(false);
  });

  it('are inert without the explicit enable flag', async () => {
    const m = await load({ NODE_ENV: 'development', AAPDA_MUTATIONS_ENABLED: '', AAPDA_MUTATION: 'group-leak' });
    expect(m.mutant('group-leak')).toBe(false);
  });

  it('switch on exactly one mutation in an isolated test build', async () => {
    const m = await load({ NODE_ENV: 'development', AAPDA_MUTATIONS_ENABLED: '1', AAPDA_MUTATION: 'group-leak' });
    expect(m.BACKEND_MUTATIONS.filter((id) => m.mutant(id))).toEqual(['group-leak']);
  });
});
