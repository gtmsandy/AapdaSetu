import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { ActivityFeed } from '../components/ActivityFeed';
import { Groups } from '../components/Groups';
import { InviteLink, InvitePanel } from '../components/InvitePanel';
import { Roster } from '../components/Roster';
import { useIncident, type LinkState } from '../incident-store';
import { Dialog, INCIDENT_TYPE_LABEL, Pill, Shell, formatElapsed, useNow } from '../ui';
import { AttachDrones } from '../live/AttachDrones';
import { droneView, personView } from '../live/derive';
import { DronePanel } from '../live/DronePanel';
import { Legend } from '../live/Legend';
import { useLive } from '../live/live-store';
import { MapWorkspace } from '../live/MapWorkspace';
import { ShareLocation } from '../live/ShareLocation';
import { AlertBanner } from '../comms/AlertBanner';
import { CommsPanel } from '../comms/CommsPanel';
import { useNeedsAck } from '../comms/Messages';
import { CatchUp, shouldAutoOpenCatchUp } from '../components/CatchUp';
import { useComms } from '../comms/comms-store';
import { useLowData } from '../live/low-data';

const LINK_TEXT: Record<LinkState, { tone: 'ok' | 'warn' | 'danger' | 'muted'; text: string }> = {
  loading: { tone: 'muted', text: 'Loading' },
  connecting: { tone: 'warn', text: 'Connecting' },
  live: { tone: 'ok', text: 'Connected · live' },
  reconnecting: { tone: 'danger', text: 'Disconnected · reconnecting' },
  ended: { tone: 'muted', text: 'Access ended' },
  readonly: { tone: 'muted', text: 'Read-only record' },
  error: { tone: 'danger', text: 'Error' },
};

export function AccessEnded({ reason }: { reason: string | null }) {
  const text =
    reason === 'closed'
      ? 'The incident owner has closed this incident. Live access has ended for everyone outside the operator.'
      : reason === 'left'
        ? 'You left this incident. Ask the owner for a new link if you need to rejoin.'
        : 'Your access to this incident has ended or this browser was never part of it.';
  return (
    <Shell nav={false}>
      <main className="as-page" style={{ maxWidth: 720 }}>
        <section className="as-card" data-spine="ink" role="alert" data-testid="access-ended" data-reason={reason ?? ''}>
          <span className="as-label">Access ended</span>
          <h1 className="as-card__title">{reason === 'closed' ? 'This incident is closed.' : 'You are no longer in this incident.'}</h1>
          <p className="as-muted">{text}</p>
          <div className="as-row">
            <Link to="/" className="as-btn as-btn--sm">
              ← AapdaSetu home
            </Link>
            <Link to="/owner" className="as-btn as-btn--sm as-btn--ghost">
              Incident owner? Open the record from the owner workspace
            </Link>
          </div>
        </section>
      </main>
    </Shell>
  );
}

export function IncidentPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { snapshot: s, feed, link, endedReason, error, clockOffsetMs, rttMs, open, close } = useIncident();
  const lowData = useLowData();
  const now = useNow();
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const liveDrones = useLive((x) => x.drones);
  const locations = useLive((x) => x.locations);
  const movedAt = useLive((x) => x.movedAt);
  const locationAt = useLive((x) => x.locationAt);
  const [droneId, setDroneId] = useState<string | null>(null);
  // Phones show one section at a time (chat first); desktops show all, with a compact map.
  const [view, setView] = useState<'chat' | 'map' | 'drones' | 'people' | 'log'>('chat');
  const [catchUp, setCatchUp] = useState(false);
  const autoCatchUp = useRef<string | null>(null);
  useEffect(() => {
    // Opens once by itself for someone who joined by link; the top-bar button reopens it any time.
    if (!s || autoCatchUp.current === s.incident.id) return;
    autoCatchUp.current = s.incident.id;
    if (s.incident.status === 'active' && shouldAutoOpenCatchUp(s.incident.id, s.me)) setCatchUp(true);
  }, [s]);
  const [mapBig, setMapBig] = useState(false);
  const needAck = useNeedsAck().length;

  // Freshness runs on this browser's clock; live-store converts every receipt time onto it.
  // (The elapsed clock still uses the measured server offset; ±1 s is fine there.)
  const viewerNow = now;
  const viewerConnected = link === 'live';
  const droneLink = useLive((x) => x.droneLink);
  const linkDownSince = droneLink && !droneLink.connected ? droneLink.since : null;
  const drones = useMemo(() => (s ? s.incident.drones.map((d) => droneView(d, liveDrones[d], viewerNow, viewerConnected, linkDownSince)) : []), [s, liveDrones, viewerNow, viewerConnected, linkDownSince]);
  const people = useMemo(
    () => (s ? s.members.filter((m) => m.role !== 'reviewer').map((m) => personView(m, locations[m.id], locationAt[m.id], movedAt[m.id], viewerNow, viewerConnected, s.locationSharing.find((x) => x.memberId === m.id))) : []),
    [s, locations, locationAt, movedAt, viewerNow, viewerConnected]
  );
  const where = useMemo(() => Object.fromEntries(people.map((p) => [p.member.id, p])), [people]);
  useEffect(() => {
    if (s && (!droneId || !s.incident.drones.includes(droneId))) setDroneId(s.incident.drones[0] ?? null);
  }, [s, droneId]);

  useEffect(() => {
    void open(id);
    return () => close();
  }, [id, open, close]);

  // Messages that failed while offline are retried when the connection returns (same clientId: no duplicates).
  const flush = useComms((x) => x.flush);
  useEffect(() => {
    if (link === 'live') flush(id);
  }, [link, id, flush]);

  useEffect(() => {
    if (link === 'readonly') nav(`/review/${id}`, { replace: true });
  }, [link, id, nav]);

  if (link === 'ended') return <AccessEnded reason={endedReason} />;
  if (link === 'error')
    return (
      <Shell>
        <main className="as-page">
          <p className="as-error" role="alert">
            {error}
          </p>
        </main>
      </Shell>
    );
  if (!s)
    return (
      <Shell>
        <main className="as-page">
          <p className="as-muted">Opening the incident…</p>
        </main>
      </Shell>
    );

  const me = s.me;
  const isOwner = me.role === 'owner';
  const canManageGroups = me.role === 'owner' || me.role === 'commander';
  const elapsed = now + clockOffsetMs - new Date(s.incident.createdAt).getTime();
  const lt = LINK_TEXT[link];

  const doClose = async () => {
    setBusy(true);
    await api.post(`/api/incidents/${id}/close`).catch((e) => alert(e.message));
    setBusy(false);
    setConfirmClose(false);
  };
  const doLeave = async () => {
    setBusy(true);
    await api.post(`/api/incidents/${id}/leave`).catch((e) => alert(e.message));
    setBusy(false);
  };

  return (
    <Shell
      nav={false}
      right={
        <>
          <button type="button" className={`as-btn as-btn--sm${needAck ? ' as-btn--danger' : ''}`} onClick={() => setCatchUp(true)} aria-haspopup="dialog" data-testid="catchup-open">
            ⟲ Catch-up{needAck ? ` · ${needAck}` : ''}
          </button>
          <Pill tone={lt.tone} testId="link-state" state={link} ring={link !== 'live'} label={rttMs !== null ? `Round trip ${rttMs} ms` : undefined}>
            {lt.text}
          </Pill>
          <label className="as-radio as-lowdata" title="Video and photos load only when you ask. Orders, positions and hazards keep flowing.">
            <input type="checkbox" checked={lowData.on} onChange={(e) => lowData.set(e.target.checked)} data-testid="lowdata-toggle" /> Low data
          </label>
          {isOwner ? (
            <button className="as-btn as-btn--sm as-btn--danger" onClick={() => setConfirmClose(true)} data-testid="incident-close-open">
              Close incident
            </button>
          ) : (
            <button className="as-btn as-btn--sm" onClick={() => setConfirmLeave(true)} data-testid="incident-leave-open">
              Leave
            </button>
          )}
        </>
      }
    >
      <div style={{ padding: '14px clamp(16px, 3vw, 28px)', borderBottom: '2px solid rgb(var(--ink))' }}>
        <div className="as-incident-head">
          <Pill tone="danger" testId="incident-status">
            {s.incident.status === 'active' ? 'Active' : 'Closed'}
          </Pill>
          <span className="as-label">{INCIDENT_TYPE_LABEL[s.incident.type] ?? s.incident.type}</span>
          <h1 className="as-h2" style={{ flex: '1 1 320px' }} data-testid="incident-title">
            {s.incident.title}
          </h1>
          <div style={{ textAlign: 'right' }}>
            <div className="as-label">Running for</div>
            <div className="as-clock" data-testid="incident-elapsed" aria-live="off">
              {formatElapsed(elapsed)}
            </div>
          </div>
        </div>
        {lowData.suggestion && !lowData.on && (
          <div className="as-banner as-banner--warn" style={{ marginTop: 12 }} role="status" data-testid="lowdata-suggestion">
            <span className="as-banner__body">{lowData.suggestion} Switch to low-data mode? Video and photos will load only when you ask; orders, positions and hazards keep flowing.</span>
            <button className="as-btn as-btn--sm as-btn--primary" onClick={() => lowData.set(true)}>
              Use low data
            </button>
            <button className="as-btn as-btn--sm" onClick={() => lowData.set(false)}>
              No thanks
            </button>
          </div>
        )}
        {link === 'reconnecting' && (
          <div className="as-banner as-banner--danger" style={{ marginTop: 12 }} role="status" data-testid="link-banner">
            <strong className="as-label" style={{ color: 'inherit' }}>
              ⚠ Connection lost
            </strong>
            <span>You are seeing the last known state. Nothing here is live until the connection returns. Reconnecting automatically…</span>
          </div>
        )}
      </div>

      <div className="as-ws__alerts">
        <AlertBanner incidentId={id} />
      {drones.some((d) => d.coverage) && (
        <div className="as-alerts" data-testid="coverage-warnings">
          {drones
            .filter((d) => d.coverage)
            .map((d) => (
              <div key={d.id} className={`as-banner ${d.coverage!.level === 'danger' ? 'as-banner--danger' : 'as-banner--warn'}`} role="status" data-testid="coverage-warning" data-device-id={d.id} data-level={d.coverage!.level}>
                <strong className="as-label" style={{ color: 'inherit' }}>
                  ✈ Coverage
                </strong>
                <span className="as-banner__body">{d.coverage!.text}</span>
              </div>
            ))}
        </div>
      )}
      </div>

      <div className="as-ws" data-view={view} data-map={mapBig ? 'big' : 'compact'}>
        <aside className="as-ws__col as-ws__people" aria-label="People and groups">
          {isOwner && <InviteLink incidentId={id} invitations={s.invitations ?? []} active={s.incident.status === 'active'} />}
          <ShareLocation incidentId={id} centre={s.incident.location} enabled={s.incident.status === 'active'} />
          <Roster members={s.members} meId={me.id} canGrant={isOwner} incidentId={id} where={where} viewerConnected={viewerConnected} />
          <Groups groups={s.groups} members={s.members} canManage={canManageGroups} incidentId={id} />
          {isOwner && (
            <details className="as-details">
              <summary className="as-label">Reviewer link, issued links &amp; drones</summary>
              <InvitePanel incidentId={id} invitations={s.invitations ?? []} active={s.incident.status === 'active'} />
              <AttachDrones incidentId={id} attached={s.incident.drones} />
            </details>
          )}
        </aside>

        <main className="as-ws__main">
          <CatchUp incidentId={id} drones={drones} open={catchUp} onOpen={() => setCatchUp(true)} onClose={() => setCatchUp(false)} />
          <section className="as-ws__map" aria-label="Live map">
            <button type="button" className="as-btn as-btn--sm as-mapsize" onClick={() => setMapBig((x) => !x)} aria-pressed={mapBig} data-testid="map-size-toggle">
              {mapBig ? '⤡ Smaller map' : '⤢ Expand map'}
            </button>
            <MapWorkspace
              incident={s.incident}
              me={me}
              members={s.members}
              groups={s.groups}
              annotations={s.annotations}
              drones={drones}
              people={people}
              observations={s.observations}
              viewRequests={s.viewRequests}
              selectedDroneId={droneId}
              onSelectDrone={setDroneId}
            />
          </section>
          <div className="as-ws__pair">
            <section className="as-ws__drones" aria-label="Drones">
              <DronePanel incidentId={id} drones={drones} live={liveDrones} selectedId={droneId} onSelect={setDroneId} viewerConnected={viewerConnected} />
              <details className="as-details">
                <summary className="as-label">Map legend</summary>
                <Legend />
              </details>
            </section>
            <section className="as-ws__log" aria-label="Activity log">
              <ActivityFeed events={feed} members={s.members} groups={s.groups} />
            </section>
          </div>
        </main>

        <aside className="as-ws__col as-ws__chat" aria-label="Communications">
          <CommsPanel incidentId={id} />
        </aside>
      </div>

      <nav className="as-mtabs" aria-label="Sections">
        {(
          [
            ['chat', '💬', 'Chat', needAck],
            ['map', '🗺', 'Map', 0],
            ['drones', '✈', 'Drones', 0],
            ['people', '👥', 'People', 0],
            ['log', '🕑', 'Log', 0],
          ] as const
        ).map(([v, icon, label, n]) => (
          <button key={v} type="button" className="as-mtab" aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)} data-testid={`mtab-${v}`}>
            <span aria-hidden>{icon}</span>
            {label}
            {n > 0 && <span className="as-count as-count--alert">{n}</span>}
          </button>
        ))}
      </nav>

      {confirmClose && (
        <Dialog title="Close this incident?" onClose={() => setConfirmClose(false)}>
          <p>Everyone outside the operator loses access immediately: live map, video and messages. Links stop working. The record becomes read-only and cannot be edited by anyone.</p>
          <div className="as-row">
            <button className="as-btn as-btn--danger" disabled={busy} onClick={doClose} data-testid="incident-close-confirm">
              {busy ? 'Closing…' : 'Close incident'}
            </button>
            <button className="as-btn" onClick={() => setConfirmClose(false)}>
              Keep it open
            </button>
          </div>
        </Dialog>
      )}
      {confirmLeave && (
        <Dialog title="Leave this incident?" onClose={() => setConfirmLeave(false)}>
          <p>Everyone will see that you have left, so nobody keeps waiting on you. You will need a new link to come back.</p>
          <div className="as-row">
            <button className="as-btn as-btn--danger" disabled={busy} onClick={doLeave} data-testid="incident-leave-confirm">
              Leave
            </button>
            <button className="as-btn" onClick={() => setConfirmLeave(false)}>
              Stay
            </button>
          </div>
        </Dialog>
      )}
    </Shell>
  );
}
