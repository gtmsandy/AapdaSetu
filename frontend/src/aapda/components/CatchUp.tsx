/**
 * Late-join catch-up (FR-5.1, S-6.7.2). Someone arriving mid-incident needs the
 * current situation before the history: what is dangerous, what they have been
 * told to do, what is still open, what was said before they arrived, and the last
 * few things that changed.
 *
 * Built only from the snapshot (current state), live drone state and the event log.
 * It opens by itself the first time a person who joined by link enters the incident,
 * and can be reopened at any time from the top bar or the summary strip.
 */
import { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { AnnotationDTO, IncidentEventDTO } from '@cockpit/protocol';
import { useIncident } from '../incident-store';
import { describeEvent } from '../event-text';
import { useNeedsAck } from '../comms/Messages';
import { formatClock, formatElapsed } from '../ui';
import type { DroneView } from '../live/derive';

/** Event types that change what people should do or avoid. */
const KEY_EVENTS = new Set(['incident.created', 'annotation.created', 'annotation.updated', 'annotation.deleted', 'message.sent', 'observation.created', 'request.created', 'member.role_changed', 'drone.attached', 'drone.detached']);
const DANGER_KINDS = new Set<AnnotationDTO['kind']>(['hazard', 'boundary']);
const OPEN_REQ = ['open', 'assigned', 'accepted', 'in_progress'];

const seenKey = (incidentId: string, memberId: string) => `aapda.catchup.${incidentId}.${memberId}`;
/** First visit of someone who joined by link (not the owner who started it, not a reviewer). */
export function shouldAutoOpenCatchUp(incidentId: string, me: { id: string; role: string }) {
  if (me.role === 'owner' || me.role === 'reviewer') return false;
  try {
    return localStorage.getItem(seenKey(incidentId, me.id)) !== 'seen';
  } catch {
    return true;
  }
}

function useCatchUpView(drones: DroneView[]) {
  const s = useIncident((x) => x.snapshot);
  const feed = useIncident((x) => x.feed);
  const needAck = useNeedsAck();
  return useMemo(() => {
    if (!s) return null;
    const hazards = s.annotations.filter((a) => DANGER_KINDS.has(a.kind) || a.props.severity === 'high');
    const zones = s.annotations.filter((a) => !hazards.includes(a) && ['polygon', 'circle', 'line', 'search_area', 'staging'].includes(a.kind));
    const units = s.annotations.filter((a) => a.kind === 'unit' && a.props.unitStatus !== 'left');
    const openReq = s.viewRequests.filter((r) => OPEN_REQ.includes(r.status));
    const standing = s.messages.filter((m) => m.kind === 'order' || m.kind === 'alert').slice(-6).reverse();
    const joinedAt = Date.parse(s.me.joinedAt);
    const before = s.messages.filter((m) => m.kind === 'message' && Date.parse(m.createdAt) < joinedAt && m.senderId !== s.me.id);
    const reports = s.observations.slice(-5).reverse();
    const warnings = drones.flatMap((d) => {
      const out: { id: string; level: 'warn' | 'danger'; text: string }[] = [];
      if (d.coverage) out.push({ id: d.id, level: d.coverage.level === 'danger' ? 'danger' : 'warn', text: d.coverage.text });
      if (d.f.position.state === 'DISCONNECTED' || d.f.position.state === 'STALE') out.push({ id: d.id, level: 'warn', text: `position is ${d.f.position.state.toLowerCase()}` });
      return out;
    });
    const recent = (feed as IncidentEventDTO[]).filter((e) => KEY_EVENTS.has(e.type)).slice(-6).reverse();
    const people = s.members.filter((m) => !m.leftAt && m.role !== 'reviewer');
    const online = people.filter((m) => m.online).length;
    const late = joinedAt - Date.parse(s.incident.createdAt);
    return { s, needAck, hazards, zones, units, openReq, standing, before, reports, warnings, recent, people, online, late };
  }, [s, feed, needAck, drones]);
}

/** One-line situation strip above the map; opens the full catch-up. */
export function CatchUp({ incidentId, drones, open, onOpen, onClose }: { incidentId: string; drones: DroneView[]; open: boolean; onOpen: () => void; onClose: () => void }) {
  const v = useCatchUpView(drones);
  if (!v) return null;
  const summary = `${v.hazards.length} hazard${v.hazards.length === 1 ? '' : 's'} · ${v.needAck.length} waiting for you · ${v.openReq.length} open request${v.openReq.length === 1 ? '' : 's'} · ${v.online} online`;
  return (
    <>
      <section className={`as-catchup${v.needAck.length ? ' as-catchup--urgent' : ''}`} aria-label="Situation summary" data-testid="catchup" data-open={open}>
        <button type="button" className="as-catchup__head" onClick={onOpen} aria-haspopup="dialog" data-testid="catchup-toggle">
          <strong className="as-label">Situation now</strong>
          <span className="as-small" data-testid="catchup-summary">
            {summary}
          </span>
          <span className="as-label">Catch-up ›</span>
        </button>
      </section>
      {/* Portalled to <body>: on phones the column this strip lives in is hidden behind the Chat tab. */}
      {open && createPortal(<CatchUpDialog incidentId={incidentId} v={v} onClose={onClose} />, document.body)}
    </>
  );
}

function CatchUpDialog({ incidentId, v, onClose }: { incidentId: string; v: NonNullable<ReturnType<typeof useCatchUpView>>; onClose: () => void }) {
  const { s } = v;
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    try {
      localStorage.setItem(seenKey(incidentId, s.me.id), 'seen');
    } catch {
      /* private mode */
    }
    onClose();
  };
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const name = (id: string) => s.members.find((m) => m.id === id)?.displayName ?? 'someone';
  const lateMin = Math.round(v.late / 60_000);

  return (
    <div className="as-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div ref={ref} className="as-card as-dialog as-cu" role="dialog" aria-modal="true" aria-labelledby="cu-title" data-testid="catchup-dialog">
        <div className="as-cu__head">
          <div>
            <h2 id="cu-title" className="as-h2" style={{ margin: 0 }}>
              Catch-up: what you need to know
            </h2>
            <p className="as-small as-muted" style={{ margin: '4px 0 0' }}>
              {s.incident.title} · {s.incident.type.replace(/_/g, ' ')} · started {formatClock(s.incident.createdAt)} · running {formatElapsed(Date.now() - Date.parse(s.incident.createdAt))}
            </p>
            {s.me.role !== 'owner' && lateMin >= 1 && (
              <p className="as-small" style={{ margin: '4px 0 0' }} data-testid="catchup-late">
                You joined {lateMin} min after it started. This is what happened before you arrived.
              </p>
            )}
          </div>
          <button type="button" className="as-btn as-btn--sm as-btn--ghost" onClick={close} aria-label="Close catch-up">
            ✕
          </button>
        </div>

        <div className="as-cu__stats">
          <Stat n={v.people.length} label="Responders in" sub={`${v.online} online`} />
          <Stat n={s.incident.drones.length} label="Drones assigned" />
          <Stat n={v.hazards.length} label="Hazards / no-go" tone={v.hazards.length ? 'danger' : undefined} />
          <Stat n={v.openReq.length} label="Open drone requests" />
          <Stat n={v.needAck.length} label="Waiting for you" tone={v.needAck.length ? 'danger' : undefined} testId="catchup-waiting" />
        </div>

        <div className="as-cu__grid">
          <Block title="📣 Priority orders & alerts" testId="catchup-orders">
            {v.standing.map((m) => {
              const mine = v.needAck.some((n) => n.id === m.id);
              return (
                <li key={m.id}>
                  <span className="as-tag">{m.kind}</span> {m.body || (m.voice ? '🎤 voice note' : '')} <span className="as-small">— {name(m.senderId)}, {formatClock(m.createdAt)}</span>
                  {mine && <strong className="as-warnText"> · waiting for your acknowledgement</strong>}
                </li>
              );
            })}
            {!v.standing.length && <li className="as-muted">No orders or alerts yet.</li>}
          </Block>

          <Block title="⚠ Active hazards & no-go areas" testId="catchup-hazards">
            {v.hazards.map((a) => (
              <li key={a.id}>
                <strong>{a.props.label || a.kind}</strong> {a.props.severity && <span className="as-small">({a.props.severity})</span>} <span className="as-small">v{a.version}, updated {formatClock(a.updatedAt)} by {name(a.updatedBy)}</span>
              </li>
            ))}
            {!v.hazards.length && <li className="as-muted">None marked.</li>}
            {v.zones.length > 0 && <li className="as-small">Also on the map: {v.zones.map((z) => z.props.label || z.kind.replace('_', ' ')).join(', ')}.</li>}
            {v.units.length > 0 && <li className="as-small">Responder units: {v.units.map((u) => `${u.props.label || u.props.unitType} (${(u.props.unitStatus ?? '').replace('_', ' ')})`).join(', ')}.</li>}
          </Block>

          <Block title={`💬 Said before you joined (${v.before.length})`} testId="catchup-before">
            {v.before.slice(-5).reverse().map((m) => (
              <li key={m.id}>
                <strong>{name(m.senderId)}:</strong> {m.body || (m.voice ? '🎤 voice note' : '')} <span className="as-small">{formatClock(m.createdAt)}</span>
              </li>
            ))}
            {!v.before.length && <li className="as-muted">Nothing was said to everyone before you joined.</li>}
            {v.before.length > 5 && <li className="as-small">…and {v.before.length - 5} earlier, all in the chat.</li>}
          </Block>

          <Block title="📡 Field reports & drone warnings" testId="catchup-reports">
            {v.warnings.map((w, i) => (
              <li key={`w${i}`} className={w.level === 'danger' ? 'as-warnText' : undefined}>
                <strong>[{w.id}]</strong> {w.text}
              </li>
            ))}
            {v.reports.map((o) => (
              <li key={o.id}>
                {o.droneId && <strong>[{o.droneId}] </strong>}
                {o.body || `${o.attachments.length} photo/video`} <span className="as-small">— {name(o.authorId)}, {formatClock(o.observedAt)}</span>
              </li>
            ))}
            {!v.reports.length && !v.warnings.length && <li className="as-muted">No reports or warnings.</li>}
          </Block>

          <Block title="🎯 Open drone requests" testId="catchup-requests">
            {v.openReq.map((r) => (
              <li key={r.id}>
                {r.note || `look at ${r.target.kind}`} <span className="as-small">· {r.status.replace('_', ' ')}</span>
              </li>
            ))}
            {!v.openReq.length && <li className="as-muted">None open.</li>}
          </Block>

          <Block title="🕑 Latest changes" testId="catchup-recent">
            {v.recent.map((e) => (
              <li key={e.seq}>
                <span className="as-small as-mono">{formatClock(e.occurredAt ?? e.recordedAt)}</span> {describeEvent(e, s.members, s.groups)}
              </li>
            ))}
            {!v.recent.length && <li className="as-muted">Nothing yet.</li>}
          </Block>
        </div>

        <div className="as-cu__foot">
          <button type="button" className="as-btn as-btn--primary" onClick={close} data-autofocus data-testid="catchup-done">
            ✓ Got it — enter live view
          </button>
        </div>
      </div>
    </div>
  );
}

function Stat({ n, label, sub, tone, testId }: { n: number; label: string; sub?: string; tone?: 'danger'; testId?: string }) {
  return (
    <div className="as-cu__stat" data-tone={tone} data-testid={testId}>
      <strong>{n}</strong>
      <span className="as-label">{label}</span>
      {sub && <span className="as-small as-muted">{sub}</span>}
    </div>
  );
}

function Block({ title, testId, children }: { title: string; testId: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="as-label">{title}</h3>
      <ul data-testid={testId}>{children}</ul>
    </section>
  );
}
