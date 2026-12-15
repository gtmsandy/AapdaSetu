import { useState } from 'react';
import type { IncidentSnapshotDTO, MessagePriority, ViewRequestDTO, ViewRequestStatus, ViewRequestTarget } from '@cockpit/protocol';
import { api } from '../api';
import { useIncident } from '../incident-store';
import { formatClock } from '../ui';
import { newClientId, usePick } from './comms-store';

export const STATUS_TEXT: Record<ViewRequestStatus, string> = {
  open: 'Open: waiting for a drone operator',
  assigned: 'Assigned',
  accepted: 'Accepted',
  in_progress: 'Looking now',
  completed: 'Done',
  cancelled: 'Cancelled',
};
const ACTIVE: ViewRequestStatus[] = ['open', 'assigned', 'accepted', 'in_progress'];

export function targetText(t: ViewRequestTarget, s: IncidentSnapshotDTO): string {
  if (t.kind === 'location') return t.label || `point ${t.latitude.toFixed(5)}, ${t.longitude.toFixed(5)}`;
  if (t.kind === 'participant') return s.members.find((m) => m.id === t.memberId)?.displayName ?? 'a person';
  return s.groups.find((g) => g.id === t.groupId)?.name ?? 'a crew';
}

function Composer({ s, incidentId }: { s: IncidentSnapshotDTO; incidentId: string }) {
  const pick = usePick((x) => x.pick);
  const picking = usePick((x) => x.purpose);
  const [kind, setKind] = useState<ViewRequestTarget['kind']>('location');
  const [pt, setPt] = useState<{ latitude: number; longitude: number } | null>(null);
  const [label, setLabel] = useState('');
  const [memberId, setMemberId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [drone, setDrone] = useState('');
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<MessagePriority>('normal');
  const [clientId, setClientId] = useState(newClientId);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const target: ViewRequestTarget | null =
    kind === 'location' ? (pt ? { kind, ...pt, label: label.trim() || null } : null) : kind === 'participant' ? (memberId ? { kind, memberId } : null) : groupId ? { kind, groupId } : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target) return setErr(kind === 'location' ? 'Pick the point on the map.' : 'Choose who to look at.');
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<ViewRequestDTO>(`/api/incidents/${incidentId}/requests`, { clientId, target, preferredDroneId: drone || null, note: note.trim(), priority });
      useIncident.getState().upsertRequest(r);
      setNote('');
      setPt(null);
      setLabel('');
      setClientId(newClientId());
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <form className="as-composer" onSubmit={submit} aria-label="Ask for a drone view" data-testid="req-composer">
      <p className="as-small">Ask the drone operators to look somewhere. This is a request to people; it does not move any drone.</p>
      <div className="as-row as-row--tight" role="radiogroup" aria-label="Look at">
        {(
          [
            ['location', 'A place'],
            ['participant', 'A person'],
            ['group', 'A crew'],
          ] as const
        ).map(([k, l]) => (
          <button type="button" key={k} role="radio" aria-checked={kind === k} className="as-chip as-chip--sm" onClick={() => setKind(k)} data-testid={`req-kind-${k}`}>
            {l}
          </button>
        ))}
      </div>
      {kind === 'location' && (
        <div className="as-row as-row--tight">
          <button type="button" className="as-btn as-btn--sm" onClick={async () => setPt((await pick('Click the map where the drone should look.')) ?? pt)} data-testid="req-pick">
            {picking ? 'Click the map…' : pt ? `📍 ${pt.latitude.toFixed(5)}, ${pt.longitude.toFixed(5)} (change)` : 'Pick on map'}
          </button>
          <input className="as-input as-input--sm" placeholder="Name (optional)" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
      )}
      {kind === 'participant' && (
        <select className="as-select as-select--sm" value={memberId} onChange={(e) => setMemberId(e.target.value)} data-testid="req-member">
          <option value="">Choose a person…</option>
          {s.members
            .filter((m) => !m.leftAt && m.role !== 'reviewer')
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
        </select>
      )}
      {kind === 'group' && (
        <select className="as-select as-select--sm" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">Choose a crew…</option>
          {s.groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      <textarea className="as-textarea" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What should they look for?" data-testid="req-note" />
      <div className="as-row as-row--tight">
        <label className="as-radio">
          Drone{' '}
          <select className="as-select as-select--sm" value={drone} onChange={(e) => setDrone(e.target.value)}>
            <option value="">any (operators decide)</option>
            {s.incident.drones.map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
        </label>
        <label className="as-radio">
          Priority{' '}
          <select className="as-select as-select--sm" value={priority} onChange={(e) => setPriority(e.target.value as MessagePriority)}>
            <option value="normal">Normal</option>
            <option value="urgent">Urgent</option>
            <option value="emergency">Emergency</option>
          </select>
        </label>
        <button className="as-btn as-btn--sm as-btn--primary" disabled={busy} data-testid="req-send">
          {busy ? 'Sending…' : 'Ask for a view'}
        </button>
      </div>
      {err && (
        <p className="as-error" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}

function RequestItem({ r, s, incidentId, canAct }: { r: ViewRequestDTO; s: IncidentSnapshotDTO; incidentId: string; canAct: boolean }) {
  const me = s.me;
  const lead = me.role === 'owner' || me.role === 'commander';
  const operator = me.profile === 'drone_operator' || lead;
  const mine = r.assigneeId === me.id;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [assignee, setAssignee] = useState('');
  const name = (id: string | null) => s.members.find((m) => m.id === id)?.displayName ?? 'someone';

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setErr(null);
    try {
      useIncident.getState().upsertRequest(await api.post<ViewRequestDTO>(`/api/incidents/${incidentId}/requests/${r.id}/${action}`, { baseVersion: r.version, ...extra }));
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };

  const buttons: [string, string][] = [];
  if (canAct) {
    if ((r.status === 'open' || (r.status === 'assigned' && mine)) && operator) buttons.push(['accept', 'Accept']);
    if (r.status === 'accepted' && mine) buttons.push(['start', 'Start looking']);
    if ((r.status === 'accepted' || r.status === 'in_progress') && (mine || lead)) buttons.push(['complete', 'Mark done']);
    if ((r.status === 'assigned' || r.status === 'accepted') && mine) buttons.push(['decline', 'Hand back']);
    if (ACTIVE.includes(r.status) && (r.requesterId === me.id || lead)) buttons.push(['cancel', 'Cancel']);
  }
  const operators = s.members.filter((m) => !m.leftAt && (m.profile === 'drone_operator' || m.role === 'commander' || m.role === 'owner'));

  return (
    <li className={`as-req as-req--${r.status}`} data-testid="req" data-id={r.id} data-status={r.status} data-version={r.version}>
      <div className="as-msg__head">
        <span className={`as-tag as-tag--req-${r.status}`}>{STATUS_TEXT[r.status]}</span>
        {r.priority !== 'normal' && <span className="as-tag as-tag--prio">{r.priority}</span>}
        <strong>Look at {targetText(r.target, s)}</strong>
        <time className="as-small" dateTime={r.updatedAt}>
          {formatClock(r.updatedAt)}
        </time>
      </div>
      {r.note && <p className="as-msg__body">{r.note}</p>}
      <p className="as-small">
        Asked by {r.requesterId === me.id ? 'you' : name(r.requesterId)}
        {r.preferredDroneId ? ` · prefers ${r.preferredDroneId}` : ' · any drone'}
        {r.assigneeId ? ` · ${r.assigneeId === me.id ? 'you have it' : `with ${name(r.assigneeId)}`}` : ''}
      </p>
      {buttons.length > 0 && (
        <div className="as-row as-row--tight">
          {buttons.map(([a, l]) => (
            <button key={a} className={`as-btn as-btn--sm${a === 'cancel' || a === 'decline' ? '' : ' as-btn--primary'}`} disabled={busy} onClick={() => void act(a)} data-testid={`req-${a}`}>
              {l}
            </button>
          ))}
        </div>
      )}
      {canAct && lead && ['open', 'assigned', 'accepted'].includes(r.status) && (
        <div className="as-row as-row--tight">
          <select className="as-select as-select--sm" value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assign to">
            <option value="">Assign to…</option>
            {operators.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
          <button className="as-btn as-btn--sm" disabled={!assignee || busy} onClick={() => void act('assign', { assigneeId: assignee })} data-testid="req-assign">
            Assign
          </button>
        </div>
      )}
      {err && (
        <p className="as-error" role="alert">
          {err}
        </p>
      )}
    </li>
  );
}

export function Requests({ s, incidentId, canSend }: { s: IncidentSnapshotDTO; incidentId: string; canSend: boolean }) {
  const [showDone, setShowDone] = useState(false);
  const list = s.viewRequests
    .filter((r) => showDone || ACTIVE.includes(r.status))
    .slice()
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return (
    <div className="as-stack" data-testid="requests">
      {canSend && <Composer s={s} incidentId={incidentId} />}
      <label className="as-radio">
        <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show done and cancelled
      </label>
      <ol className="as-msgs">
        {list.map((r) => (
          <RequestItem key={r.id} r={r} s={s} incidentId={incidentId} canAct={canSend} />
        ))}
        {list.length === 0 && <li className="as-muted">No open drone view requests.</li>}
      </ol>
    </div>
  );
}
