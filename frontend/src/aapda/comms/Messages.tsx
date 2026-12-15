import { useMemo, useRef, useState } from 'react';
import type { AudienceType, GroupDTO, IncidentSnapshotDTO, MemberDTO, MessageDTO, MessageKind, MessagePriority } from '@cockpit/protocol';
import { api } from '../api';
import { useIncident } from '../incident-store';
import { useLive } from '../live/live-store';
import { formatClock } from '../ui';
import { useComms, type Outgoing } from './comms-store';
import { VoicePlayer, VoiceRecorder, fmtDuration } from './VoiceNote';

export const QUICK = ['Need backup here', 'Area clear', 'Casualty found', 'Evacuate now', 'Need water supply', 'Standing by', 'Moving to staging'];

const KIND_LABEL: Record<MessageKind, string> = { message: 'Message', order: 'Order', alert: 'ALERT' };
const isLead = (m: MemberDTO) => m.role === 'owner' || m.role === 'commander';

/** "to Engine 3", "to everyone", "to Ravi, Meera". */
export function audienceText(m: Pick<MessageDTO, 'audience' | 'recipientIds'>, members: MemberDTO[], groups: GroupDTO[]): string {
  if (m.audience.type === 'all') return 'everyone';
  if (m.audience.type === 'groups') return m.audience.groupIds.map((g) => groups.find((x) => x.id === g)?.name ?? 'a group').join(', ');
  const names = m.audience.memberIds.map((id) => members.find((x) => x.id === id)?.displayName ?? 'someone');
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ');
}

/** Sender's view of delivery: counts, then the per-person list. */
function Receipts({ m, members }: { m: MessageDTO; members: MemberDTO[] }) {
  const n = m.receipts.length;
  const del = m.receipts.filter((r) => r.deliveredAt).length;
  const ack = m.receipts.filter((r) => r.acknowledgedAt).length;
  const name = (id: string) => members.find((x) => x.id === id)?.displayName ?? 'someone';
  return (
    <details className="as-receipts" data-testid="msg-receipts" data-delivered={del} data-acked={ack} data-total={n}>
      <summary>
        <span className="as-mono">
          Accepted · delivered {del}/{n}
          {m.requiresAck ? ` · acknowledged ${ack}/${n}` : ''}
        </span>
        {m.requiresAck && ack < n && <span className="as-small"> · waiting for {n - ack}</span>}
      </summary>
      <ul>
        {m.receipts.map((r) => (
          <li key={r.memberId} data-testid="receipt" data-member={r.memberId} data-state={r.acknowledgedAt ? 'acknowledged' : r.deliveredAt ? 'delivered' : 'accepted'}>
            <strong>{name(r.memberId)}</strong>{' '}
            {r.acknowledgedAt ? `acknowledged ${formatClock(r.acknowledgedAt)}` : r.deliveredAt ? `received on device ${formatClock(r.deliveredAt)}` : 'not yet received on their device'}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AckButton({ incidentId, m, compact }: { incidentId: string; m: MessageDTO; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/api/incidents/${incidentId}/messages/${m.id}/ack`);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <span>
      <button className={`as-btn ${compact ? 'as-btn--sm' : ''} as-btn--primary`} disabled={busy} onClick={go} data-testid="msg-ack">
        {busy ? 'Sending…' : 'Acknowledge'}
      </button>
      {err && <span className="as-error"> {err}</span>}
    </span>
  );
}

function MessageItem({ m, s, incidentId }: { m: MessageDTO; s: IncidentSnapshotDTO; incidentId: string }) {
  const mine = m.senderId === s.me.id;
  const sender = s.members.find((x) => x.id === m.senderId)?.displayName ?? 'Someone';
  const myRcpt = m.receipts.find((r) => r.memberId === s.me.id);
  const needsMyAck = !mine && m.requiresAck && !myRcpt?.acknowledgedAt && s.me.role !== 'reviewer';
  return (
    <li className={`as-msg as-msg--${m.kind} as-msg--${m.priority}${mine ? ' as-msg--mine' : ''}`} data-testid="msg" data-id={m.id} data-kind={m.kind} data-mine={mine}>
      <div className="as-msg__head">
        <span className={`as-tag as-tag--${m.kind}`}>{KIND_LABEL[m.kind]}</span>
        {m.priority !== 'normal' && m.kind !== 'alert' && <span className="as-tag as-tag--prio">{m.priority}</span>}
        <strong>{mine ? 'You' : sender}</strong>
        <span className="as-small">→ {audienceText(m, s.members, s.groups)}</span>
        <time className="as-small" dateTime={m.createdAt}>
          {formatClock(m.createdAt)}
        </time>
      </div>
      {m.body && (
        <p className="as-msg__body" data-testid="msg-body">
          {m.body}
        </p>
      )}
      {m.voice && <VoicePlayer v={m.voice} />}
      {(m.context.location || m.context.droneId) && (
        <p className="as-small as-mono">
          {m.context.location && `📍 ${m.context.location.label ?? `${m.context.location.latitude.toFixed(5)}, ${m.context.location.longitude.toFixed(5)}`}`}
          {m.context.droneId && ` ✈ ${m.context.droneId}`}
        </p>
      )}
      {mine ? (
        <Receipts m={m} members={s.members} />
      ) : needsMyAck ? (
        <AckButton incidentId={incidentId} m={m} compact />
      ) : m.requiresAck && myRcpt?.acknowledgedAt ? (
        <p className="as-small" data-testid="msg-my-ack">
          ✓ You acknowledged at {formatClock(myRcpt.acknowledgedAt)}
        </p>
      ) : null}
    </li>
  );
}

function OutItem({ o, s }: { o: Outgoing; s: IncidentSnapshotDTO }) {
  const { retry, discard } = useComms();
  return (
    <li className={`as-msg as-msg--mine as-msg--out-${o.state}`} data-testid="msg-out" data-state={o.state}>
      <div className="as-msg__head">
        <span className={`as-tag as-tag--${o.input.kind}`}>{KIND_LABEL[o.input.kind]}</span>
        <strong>You</strong>
        <span className="as-small">→ {audienceText({ audience: { type: o.input.audience.type, groupIds: o.input.audience.groupIds ?? [], memberIds: o.input.audience.memberIds ?? [] }, recipientIds: [] }, s.members, s.groups)}</span>
      </div>
      {o.input.body && <p className="as-msg__body">{o.input.body}</p>}
      {o.input.voice && <p className="as-small">🎤 Voice note · {fmtDuration(o.input.voice.durationMs)}</p>}
      {o.state === 'pending' ? (
        <p className="as-small" role="status">
          Sending… not yet accepted by the server
        </p>
      ) : (
        <p className="as-small as-error" role="alert">
          Not sent: {o.error}.{' '}
          {o.retriable && (
            <button className="as-linkbtn" onClick={() => void retry(o.clientId)} data-testid="msg-retry">
              Retry
            </button>
          )}{' '}
          <button className="as-linkbtn" onClick={() => discard(o.clientId)}>
            Discard
          </button>
        </p>
      )}
    </li>
  );
}

function Composer({ s, incidentId }: { s: IncidentSnapshotDTO; incidentId: string }) {
  const me = s.me;
  const lead = isLead(me);
  const send = useComms((x) => x.send);
  const myLoc = useLive((x) => x.locations[me.id]);
  const [kind, setKind] = useState<MessageKind>('message');
  const [aud, setAud] = useState<AudienceType>('all');
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [body, setBody] = useState('');
  const [priority, setPriority] = useState<MessagePriority>('normal');
  const [needAck, setNeedAck] = useState(false);
  const [withLoc, setWithLoc] = useState(false);
  // Position for "Attach my position": the live shared location if any, otherwise a one-off fix from this device.
  const [fix, setFix] = useState<{ latitude: number; longitude: number; at: number } | null>(null);
  const [locState, setLocState] = useState<'idle' | 'locating' | 'ok' | 'denied' | 'failed'>('idle');
  const pos = myLoc ? { latitude: myLoc.latitude, longitude: myLoc.longitude } : fix;
  const locate = () => {
    if (!('geolocation' in navigator)) return setLocState('failed');
    setLocState('locating');
    navigator.geolocation.getCurrentPosition(
      (p) => (setFix({ latitude: p.coords.latitude, longitude: p.coords.longitude, at: Date.now() }), setLocState('ok')),
      (err) => (setLocState(err.code === err.PERMISSION_DENIED ? 'denied' : 'failed'), setWithLoc(false)),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 }
    );
  };
  const toggleLoc = (on: boolean) => {
    setWithLoc(on);
    if (on && !myLoc && (!fix || Date.now() - fix.at > 60_000)) locate();
  };
  const [droneId, setDroneId] = useState('');
  const text = useRef<HTMLTextAreaElement>(null);

  const sendableGroups = lead ? s.groups : s.groups.filter((g) => me.groupIds.includes(g.id));
  const people = s.members.filter((m) => m.id !== me.id && !m.leftAt && m.role !== 'reviewer');
  const missing = aud === 'groups' ? !groupIds.length : aud === 'members' ? !memberIds.length : false;
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const submit = (e: React.FormEvent | null, voice?: { attachmentId: string; durationMs: number }) => {
    e?.preventDefault();
    if ((!body.trim() && !voice) || missing || (withLoc && !pos)) return;
    void send(incidentId, {
      ...(voice ? { voice } : {}),
      kind,
      priority: kind === 'alert' ? 'emergency' : priority,
      audience: { type: aud, groupIds: aud === 'groups' ? groupIds : [], memberIds: aud === 'members' ? memberIds : [] },
      body: body.trim(),
      requiresAck: kind !== 'message' || needAck,
      context: {
        ...(withLoc && pos ? { location: { latitude: pos.latitude, longitude: pos.longitude, label: null } } : {}),
        ...(droneId ? { droneId } : {}),
      },
    });
    setBody('');
  };

  return (
    <form className="as-composer" onSubmit={submit} aria-label="Send a message" data-testid="composer">
      <div className="as-row as-row--tight" role="radiogroup" aria-label="Type">
        {(['message', ...(lead ? (['order'] as const) : []), 'alert'] as MessageKind[]).map((k) => (
          <button type="button" key={k} role="radio" aria-checked={kind === k} className={`as-chip as-chip--sm${k === 'alert' ? ' as-chip--alert' : ''}`} onClick={() => setKind(k)} data-testid={`compose-kind-${k}`}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {kind !== 'message' && <p className="as-small">{kind === 'order' ? 'Orders ask every recipient to acknowledge.' : 'Alerts are emergency priority, sound on every device that allows it, and ask for acknowledgement.'}</p>}

      <fieldset className="as-fieldset">
        <legend className="as-label">To</legend>
        <div className="as-row as-row--tight" role="radiogroup">
          {(
            [
              ['all', 'Everyone'],
              ['groups', 'Groups'],
              ['members', 'People'],
            ] as const
          ).map(([t, l]) => (
            <label key={t} className="as-radio">
              <input type="radio" name="aud" checked={aud === t} onChange={() => setAud(t)} data-testid={`compose-aud-${t}`} /> {l}
            </label>
          ))}
        </div>
        {aud === 'groups' && (
          <div className="as-row as-row--tight">
            {sendableGroups.length === 0 && <span className="as-small">You are not in any group yet.</span>}
            {sendableGroups.map((g) => (
              <label key={g.id} className="as-radio">
                <input type="checkbox" checked={groupIds.includes(g.id)} onChange={() => setGroupIds(toggle(groupIds, g.id))} data-testid="compose-group" data-name={g.name} /> {g.name} ({g.memberIds.length})
              </label>
            ))}
          </div>
        )}
        {aud === 'members' && (
          <div className="as-row as-row--tight">
            {people.map((m) => (
              <label key={m.id} className="as-radio">
                <input type="checkbox" checked={memberIds.includes(m.id)} onChange={() => setMemberIds(toggle(memberIds, m.id))} data-testid="compose-member" data-name={m.displayName} /> {m.displayName}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <div className="as-row as-row--tight" aria-label="Quick messages">
        {QUICK.map((q) => (
          <button type="button" key={q} className="as-btn as-btn--sm as-btn--ghost" onClick={() => (setBody(q), text.current?.focus())}>
            {q}
          </button>
        ))}
      </div>
      <label className="as-field">
        <span className="as-sr">Message</span>
        <textarea ref={text} className="as-textarea" rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={'Type a message, or tap 🎤 Voice to speak…'} data-testid="compose-body" />
      </label>
      <div className="as-row as-row--tight">
        {/* A voice note goes to the audience chosen above, with the typed text (if any) as its caption. */}
        <VoiceRecorder incidentId={incidentId} disabled={missing || (withLoc && !pos)} onSend={(v) => submit(null, v)} />
      </div>
      <div className="as-row as-row--tight">
        {kind !== 'alert' && (
          <label className="as-radio">
            Priority{' '}
            <select className="as-select as-select--sm" value={priority} onChange={(e) => setPriority(e.target.value as MessagePriority)} data-testid="compose-priority">
              <option value="normal">Normal</option>
              <option value="urgent">Urgent</option>
              <option value="emergency">Emergency</option>
            </select>
          </label>
        )}
        {kind === 'message' && (
          <label className="as-radio">
            <input type="checkbox" checked={needAck} onChange={(e) => setNeedAck(e.target.checked)} data-testid="compose-needack" /> Ask to acknowledge
          </label>
        )}
        <label className="as-radio">
          <input type="checkbox" checked={withLoc} onChange={(e) => toggleLoc(e.target.checked)} data-testid="compose-withloc" /> Attach my position
        </label>
        {(withLoc || locState === 'denied' || locState === 'failed') && (
          <span className="as-small" data-testid="compose-loc-state" data-state={withLoc && pos ? 'ready' : locState} role="status">
            {withLoc && pos
              ? `📍 ${pos.latitude.toFixed(5)}, ${pos.longitude.toFixed(5)}`
              : locState === 'locating'
                ? 'Finding your position…'
                : locState === 'denied'
                  ? 'Location permission is blocked. Allow it in the browser to attach your position.'
                  : 'Could not get your position.'}
          </span>
        )}
        {s.incident.drones.length > 0 && (
          <label className="as-radio">
            About drone{' '}
            <select className="as-select as-select--sm" value={droneId} onChange={(e) => setDroneId(e.target.value)}>
              <option value="">none</option>
              {s.incident.drones.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        )}
        <button className={`as-btn as-btn--sm ${kind === 'alert' ? 'as-btn--danger' : 'as-btn--primary'}`} disabled={!body.trim() || missing || (withLoc && !pos)} data-testid="compose-send">
          Send {kind === 'message' ? '' : KIND_LABEL[kind].toLowerCase()}
        </button>
      </div>
    </form>
  );
}

export function Messages({ s, incidentId, canSend }: { s: IncidentSnapshotDTO; incidentId: string; canSend: boolean }) {
  const outbox = useComms((x) => x.outbox).filter((o) => o.incidentId === incidentId);
  const [filter, setFilter] = useState<'all' | 'ack'>('all');
  const list = useMemo(() => {
    const ms = filter === 'ack' ? s.messages.filter((m) => m.requiresAck) : s.messages;
    return ms.slice().reverse();
  }, [s.messages, filter]);
  return (
    <div className="as-stack" data-testid="messages">
      {canSend && <Composer s={s} incidentId={incidentId} />}
      <div className="as-row as-row--tight">
        <label className="as-radio">
          <input type="radio" checked={filter === 'all'} onChange={() => setFilter('all')} /> All
        </label>
        <label className="as-radio">
          <input type="radio" checked={filter === 'ack'} onChange={() => setFilter('ack')} /> Orders, alerts &amp; acks
        </label>
      </div>
      <ol className="as-msgs" aria-live="polite" aria-relevant="additions" data-testid="msg-list">
        {outbox
          .slice()
          .reverse()
          .map((o) => (
            <OutItem key={o.clientId} o={o} s={s} />
          ))}
        {list.map((m) => (
          <MessageItem key={m.id} m={m} s={s} incidentId={incidentId} />
        ))}
        {list.length === 0 && outbox.length === 0 && <li className="as-muted">No messages yet.</li>}
      </ol>
    </div>
  );
}

/** Messages that need my acknowledgement, newest first. */
export function useNeedsAck(): MessageDTO[] {
  const s = useIncident((x) => x.snapshot);
  return useMemo(() => {
    if (!s || s.me.role === 'reviewer') return [];
    return s.messages
      .filter((m) => m.senderId !== s.me.id && m.requiresAck && (m.audience.type === 'all' || m.recipientIds.includes(s.me.id)))
      .filter((m) => !m.receipts.find((r) => r.memberId === s.me.id)?.acknowledgedAt)
      .reverse();
  }, [s]);
}
