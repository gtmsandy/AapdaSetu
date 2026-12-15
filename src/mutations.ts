/**
 * Deliberate bugs for blind mutation testing (Phase 8). OFF unless ALL of:
 *   - NODE_ENV is not "production"
 *   - AAPDA_MUTATIONS_ENABLED=1
 *   - AAPDA_MUTATION names one of the ids below
 * Only the isolated QA stack (docker-compose.qa.yml) sets these. The production
 * image sets NODE_ENV=production, so every mutant() call is false there.
 *
 * SentinelQA never reads these variables or this file; the mutation harness
 * (sentinelqa/harness/) switches them and maps results afterwards.
 */
export const BACKEND_MUTATIONS = [
  'dup-participant', // join retry with the same join key creates a second member
  'premature-delivered', // message marked delivered at send time, not by the recipient's device
  'drone-coords', // drone latitude shifted ~110 m in the incident relay
  'missing-reconnect', // catch-up after reconnect sends nothing
  'cross-incident', // a session cookie from another incident is accepted
  'guest-after-close', // closing does not revoke sessions
  'audit-ack-missing', // acknowledgements are not recorded in the event log
  'group-leak', // group/direct messages visible to everyone
  'priv-escalation', // participants may send orders
  'stale-hazard', // map item updates are stored but not pushed live
] as const;
export type BackendMutation = (typeof BACKEND_MUTATIONS)[number];

const active: string | null =
  process.env.NODE_ENV !== 'production' && process.env.AAPDA_MUTATIONS_ENABLED === '1' && process.env.AAPDA_MUTATION ? process.env.AAPDA_MUTATION : null;

if (active) console.warn(`[backend] !!! MUTATION ACTIVE (test build only): ${active}`);

export const mutant = (id: BackendMutation): boolean => active === id;
