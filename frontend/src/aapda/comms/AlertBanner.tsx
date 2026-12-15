import { useEffect, useRef } from 'react';
import { useIncident } from '../incident-store';
import { formatClock } from '../ui';
import { beep, useComms } from './comms-store';
import { AckButton, audienceText, useNeedsAck } from './Messages';

/**
 * Orders and alerts waiting for my acknowledgement, pinned above the map so they
 * cannot scroll away. Optional sound plays once per new item when switched on.
 */
export function AlertBanner({ incidentId }: { incidentId: string }) {
  const s = useIncident((x) => x.snapshot);
  const pending = useNeedsAck();
  const sound = useComms((x) => x.sound);
  const setSound = useComms((x) => x.setSound);
  const heard = useRef<Set<string> | null>(null);

  useEffect(() => {
    // The first render marks what was already there (no burst of sound on page load).
    if (!heard.current) {
      heard.current = new Set(pending.map((m) => m.id));
      return;
    }
    const fresh = pending.filter((m) => !heard.current!.has(m.id));
    fresh.forEach((m) => heard.current!.add(m.id));
    if (sound && fresh.length) beep(fresh.some((m) => m.kind === 'alert' || m.priority === 'emergency') ? 'alert' : 'order');
  }, [pending, sound]);

  if (!s) return null;
  return (
    <div className="as-alerts" data-testid="alert-banner" data-count={pending.length}>
      <div className="as-row as-row--tight" style={{ justifyContent: 'space-between' }}>
        <span className="as-label">{pending.length ? `${pending.length} waiting for your acknowledgement` : 'No orders or alerts waiting for you'}</span>
        <label className="as-radio" title="Play a warning tone when an order or alert arrives">
          <input type="checkbox" checked={sound} onChange={(e) => setSound(e.target.checked)} data-testid="sound-toggle" /> Sound
        </label>
      </div>
      {pending.slice(0, 3).map((m) => {
        const sender = s.members.find((x) => x.id === m.senderId)?.displayName ?? 'Someone';
        return (
          <div key={m.id} className={`as-banner ${m.kind === 'alert' || m.priority === 'emergency' ? 'as-banner--danger as-banner--loud' : 'as-banner--warn'}`} role="alert" data-testid="alert-item" data-id={m.id} data-kind={m.kind}>
            <strong className="as-label" style={{ color: 'inherit' }}>
              {m.kind === 'alert' ? '⚠ ALERT' : m.kind === 'order' ? 'ORDER' : 'Please acknowledge'} · {sender} → {audienceText(m, s.members, s.groups)} · {formatClock(m.createdAt)}
            </strong>
            <span className="as-banner__body">{m.body}</span>
            <AckButton incidentId={incidentId} m={m} />
          </div>
        );
      })}
      {pending.length > 3 && <p className="as-small">+{pending.length - 3} more in Messages.</p>}
    </div>
  );
}
