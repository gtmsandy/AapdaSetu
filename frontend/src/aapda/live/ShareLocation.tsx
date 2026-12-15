import { fmtAge } from './freshness';
import { useLocationSharing, type ShareMode } from './location-sharing';
import { useNow } from '../ui';

const OPTIONS: { mode: ShareMode; label: string; hint: string }[] = [
  { mode: 'off', label: 'Not sharing', hint: 'Others do not see you on the map.' },
  { mode: 'gps', label: 'Use my location', hint: 'Your browser will ask first. Sent every 5 s.' },
  { mode: 'simulated', label: 'Simulated position', hint: 'For drills and demos. Shown as SIM to everyone.' },
];

export function ShareLocation({ incidentId, centre, enabled }: { incidentId: string; centre: { latitude: number; longitude: number }; enabled: boolean }) {
  const { status, setMode, walking, setWalking } = useLocationSharing(incidentId, centre, enabled);
  const now = useNow();
  return (
    <section aria-labelledby="share-title" data-testid="share-location" data-mode={status.mode}>
      <div className="as-section-head">
        <h2 id="share-title" className="as-h3">
          My position
        </h2>
        {status.lastSentAt && <span className="as-label" data-testid="share-last">sent {fmtAge(now - status.lastSentAt)} ago</span>}
      </div>
      <div role="radiogroup" aria-label="Share my position" className="as-chips as-chips--stack">
        {OPTIONS.map((o) => (
          <button key={o.mode} role="radio" aria-checked={status.mode === o.mode} className="as-chip" onClick={() => setMode(o.mode)} disabled={!enabled} data-testid={`share-${o.mode}`}>
            <span style={{ fontWeight: 600 }}>{o.label}</span>
            <span className="as-hint">{o.hint}</span>
          </button>
        ))}
      </div>
      {status.mode === 'simulated' && (
        <label className="as-filter" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={!walking} onChange={(e) => setWalking(!e.target.checked)} data-testid="share-stand-still" /> Stand still (still reporting)
        </label>
      )}
      {status.error && (
        <p className="as-error" role="alert" data-testid="share-error">
          {status.error}
        </p>
      )}
    </section>
  );
}
