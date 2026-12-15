import type { MemberDTO } from '@cockpit/protocol';
import { api } from '../api';
import { Pill, ROLE_LABEL, formatClock, initials, profileMeta } from '../ui';
import type { PersonView } from '../live/derive';
import { FreshPill } from '../live/FreshPill';
import { fmtAge } from '../live/freshness';

function Presence({ m, viewerConnected }: { m: MemberDTO; viewerConnected: boolean }) {
  if (m.leftAt) return <Pill tone="muted" ring>Left {formatClock(m.leftAt)}</Pill>;
  // While I am offline I cannot know who is online now: show the last known state, labelled.
  if (!viewerConnected) return <Pill tone="muted" ring label="You are disconnected; this is the last known state.">{m.online ? 'Was online' : 'Was offline'} · unknown now</Pill>;
  if (m.online) return <Pill tone="ok">Online</Pill>;
  if (!m.lastSeenAt) return <Pill tone="muted" ring>Not connected yet</Pill>;
  return <Pill tone="warn" ring>Offline since {formatClock(m.lastSeenAt)}</Pill>;
}

export function Roster({ members, meId, canGrant, incidentId, readOnly, where, viewerConnected = true }: { members: MemberDTO[]; meId: string; canGrant: boolean; incidentId: string; readOnly?: boolean; where?: Record<string, PersonView>; viewerConnected?: boolean }) {
  const people = members.filter((m) => m.role !== 'reviewer');
  const order = (m: MemberDTO) => (m.leftAt ? 3 : m.online ? 0 : m.lastSeenAt ? 1 : 2);
  const sorted = [...people].sort((a, b) => order(a) - order(b) || a.displayName.localeCompare(b.displayName));
  const here = people.filter((m) => !m.leftAt);
  const online = here.filter((m) => m.online);
  const setRole = (id: string, role: 'commander' | 'participant') => api.post(`/api/incidents/${incidentId}/members/${id}/role`, { role }).catch((e) => alert(e.message));

  return (
    <section aria-labelledby="roster-title" data-testid="roster">
      <div className="as-section-head">
        <h2 id="roster-title" className="as-h3">
          People
        </h2>
        <span className="as-label" data-testid="roster-counts">
          {here.length} in · {readOnly ? 'record' : viewerConnected ? `${online.length} online` : 'online status unknown (you are offline)'}
        </span>
      </div>
      <ul className="as-list">
        {sorted.map((m) => {
          const meta = profileMeta(m.profile);
          return (
            <li key={m.id} data-testid={`roster-member`} data-member-id={m.id} data-member-name={m.displayName} data-online={m.online} data-left={!!m.leftAt}>
              <span className="as-avatar" aria-hidden="true" style={{ opacity: m.leftAt ? 0.4 : 1 }}>
                {initials(m.displayName)}
              </span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 600, fontFamily: 'var(--f-head)' }}>
                  {m.displayName}
                  {m.id === meId && <span className="as-muted"> (you)</span>}
                </div>
                <div className="as-label" style={{ marginTop: 2 }}>
                  {meta.code} · {meta.label}
                  {(m.role === 'owner' || m.role === 'commander') && <> · {ROLE_LABEL[m.role]}</>}
                </div>
                {where?.[m.id]?.loc && !m.leftAt && (
                  <div className="as-row" style={{ marginTop: 6, gap: 6 }} data-testid="roster-location" data-freshness={where[m.id].f.state} data-source={where[m.id].loc!.source}>
                    <span className="as-label">📍 {where[m.id].loc!.source === 'simulated' ? 'Simulated' : 'GPS'}</span>
                    <FreshPill f={where[m.id].f} compact />
                    {where[m.id].f.state === 'LIVE' && (where[m.id].stillForMs ?? 0) > 60_000 && <span className="as-hint">not moved for {fmtAge(where[m.id].stillForMs!)}</span>}
                  </div>
                )}
                <div style={{ marginTop: 6 }} className="as-row">
                  {!readOnly && <Presence m={m} viewerConnected={readOnly ? true : viewerConnected} />}
                  {canGrant && !m.leftAt && m.role === 'participant' && (
                    <button className="as-btn as-btn--sm as-btn--ghost" onClick={() => setRole(m.id, 'commander')} data-testid="make-commander">
                      Make commander
                    </button>
                  )}
                  {canGrant && !m.leftAt && m.role === 'commander' && (
                    <button className="as-btn as-btn--sm as-btn--ghost" onClick={() => setRole(m.id, 'participant')}>
                      Remove commander
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
