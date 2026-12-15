import type { FreshnessResult } from './freshness';
import { fmtAge } from './freshness';
import { Pill, type Tone } from '../ui';

const TONE: Record<FreshnessResult['state'], Tone> = { LIVE: 'ok', DELAYED: 'warn', STALE: 'danger', DISCONNECTED: 'danger', UNAVAILABLE: 'muted' };

/** One source's freshness: state word (never colour alone), age, and the reason on hover / for screen readers. */
export function FreshPill({ f, testId, compact }: { f: FreshnessResult; testId?: string; compact?: boolean }) {
  const age = f.ageMs !== null && f.state !== 'LIVE' && f.state !== 'UNAVAILABLE' ? ` · ${fmtAge(f.ageMs)}` : '';
  return (
    <span title={f.reason} data-testid={testId} data-freshness={f.state} data-age-ms={f.ageMs ?? ''} style={{ display: 'inline-flex' }}>
      <Pill tone={TONE[f.state]} ring={f.state !== 'LIVE'} label={`${f.state}. ${f.reason}`}>
        {compact ? f.state : `${f.state}${age}`}
      </Pill>
    </span>
  );
}
