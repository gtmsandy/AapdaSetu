import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { DroneSampleDTO, IncidentEventDTO, IncidentSnapshotDTO, ParticipantLocationDTO } from '@cockpit/protocol';
import { api, ApiError } from '../api';
import { ActivityFeed } from '../components/ActivityFeed';
import { Roster } from '../components/Roster';
import { INCIDENT_TYPE_LABEL, Pill, Shell, formatElapsed } from '../ui';
import { AccessEnded } from './IncidentPage';
import { MapWorkspace } from '../live/MapWorkspace';
import { replayAt } from '../live/replay';
import { describeEvent } from '../event-text';

interface Record {
  snap: IncidentSnapshotDTO;
  events: IncidentEventDTO[];
  samples: DroneSampleDTO[];
  locations: ParticipantLocationDTO[];
}

async function loadRecord(id: string): Promise<Record> {
  const snap = await api.get<IncidentSnapshotDTO>(`/api/incidents/${id}/snapshot`);
  const events: IncidentEventDTO[] = [];
  for (let after = 0; ; ) {
    const { events: page } = await api.get<{ events: IncidentEventDTO[] }>(`/api/incidents/${id}/events?after=${after}&limit=1000`);
    events.push(...page);
    if (page.length < 1000) break;
    after = page.at(-1)!.seq;
  }
  const [{ samples }, { locations }] = await Promise.all([
    api.get<{ samples: DroneSampleDTO[] }>(`/api/incidents/${id}/drone-track`),
    api.get<{ locations: ParticipantLocationDTO[] }>(`/api/incidents/${id}/locations`),
  ]);
  return { snap, events, samples, locations };
}

function download(name: string, type: string, body: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Read-only record with replay. Loads over HTTP only: reviewers never hold a live socket. */
export function ReviewPage() {
  const { id = '' } = useParams();
  const [rec, setRec] = useState<Record | null>(null);
  const [denied, setDenied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);

  useEffect(() => {
    loadRecord(id).then(
      (r) => {
        setRec(r);
        setAt(r.snap.incident.closedAt ? Date.parse(r.snap.incident.closedAt) : Date.now());
      },
      (e) => (e instanceof ApiError && e.status === 401 ? setDenied(true) : setErr((e as Error).message))
    );
  }, [id]);

  const start = rec ? Date.parse(rec.snap.incident.createdAt) : 0;
  const end = rec ? (rec.snap.incident.closedAt ? Date.parse(rec.snap.incident.closedAt) : Date.now()) : 0;
  // The slider moves in whole seconds from the start; round its top up so End reaches the true last moment.
  const top = start + Math.ceil((end - start) / 1000) * 1000;

  // Play: 60× real time, i.e. one minute of the incident per second.
  useEffect(() => {
    if (!playing || at === null) return;
    const t = setInterval(() => setAt((x) => {
      const next = (x ?? start) + 6000;
      if (next >= end) setPlaying(false);
      return Math.min(next, end);
    }), 100);
    return () => clearInterval(t);
  }, [playing, start, end, at === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const frame = useMemo(() => (rec && at !== null ? replayAt(at, { events: rec.events, samples: rec.samples, locations: rec.locations, members: rec.snap.members, drones: rec.snap.incident.drones }) : null), [rec, at]);

  if (denied) return <AccessEnded reason={null} />;
  if (!rec || !frame || at === null)
    return (
      <Shell>
        <main className="as-page">{err ? <p className="as-error">{err}</p> : <p className="as-muted">Loading the record…</p>}</main>
      </Shell>
    );

  const { snap, events } = rec;
  const exportJson = () =>
    download(
      `incident-${snap.incident.id}.json`,
      'application/json',
      JSON.stringify({ exportedAt: new Date().toISOString(), note: 'Exported from the AapdaSetu record. Delivered ≠ read; acknowledged = the person pressed Acknowledge. Video is not recorded.', incident: snap.incident, members: snap.members, groups: snap.groups, annotations: snap.annotations, messages: snap.messages, observations: snap.observations, viewRequests: snap.viewRequests, events, droneSamples: rec.samples, participantLocations: rec.locations }, null, 2)
    );
  const exportCsv = () =>
    download(
      `incident-${snap.incident.id}-timeline.csv`,
      'text/csv',
      ['seq,recorded_at,occurred_at,type,actor,description', ...events.map((e) => [e.seq, e.recordedAt, e.occurredAt, e.type, snap.members.find((m) => m.id === e.actorMemberId)?.displayName ?? '', describeEvent(e, snap.members, snap.groups)].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\n')
    );

  return (
    <Shell nav={false} right={<Pill tone="muted" ring testId="review-mode">Read-only record</Pill>}>
      <main className="as-page as-review">
        <p className="as-eyebrow">Incident record · {INCIDENT_TYPE_LABEL[snap.incident.type] ?? snap.incident.type}</p>
        <h1 className="as-h1" style={{ maxWidth: '24ch' }} data-testid="review-title">
          {snap.incident.title}
        </h1>
        <div className="as-grid-3">
          <div className="as-card as-card--flat">
            <span className="as-label">Started</span>
            <div className="as-card__title as-mono" data-testid="review-start">
              {new Date(start).toLocaleString()}
            </div>
          </div>
          <div className="as-card as-card--flat" data-spine={snap.incident.closedAt ? 'ink' : 'danger'}>
            <span className="as-label">{snap.incident.closedAt ? 'Closed' : 'Still active'}</span>
            <div className="as-card__title as-mono" data-testid="review-end">
              {snap.incident.closedAt ? new Date(end).toLocaleString() : '—'}
            </div>
          </div>
          <div className="as-card as-card--flat">
            <span className="as-label">Duration · record</span>
            <div className="as-card__title as-mono">
              {formatElapsed(end - start)} · {events.length} events · {rec.samples.length} drone samples
            </div>
          </div>
        </div>
        <div className="as-row as-noprint" style={{ marginTop: 12 }}>
          <button className="as-btn as-btn--sm" onClick={exportJson} data-testid="export-json">
            Export full record (JSON)
          </button>
          <button className="as-btn as-btn--sm" onClick={exportCsv} data-testid="export-csv">
            Export timeline (CSV)
          </button>
          <button className="as-btn as-btn--sm" onClick={() => window.print()}>
            Print report
          </button>
        </div>
        <p className="as-small as-muted">
          What this record can and cannot show: "delivered" means the person's device received a message, not that they read it; "acknowledged" means they pressed Acknowledge. Drone video is not recorded, so nothing here establishes what anyone actually saw.
        </p>
        <hr className="as-rule" />

        <section aria-label="Map replay" className="as-replay" data-testid="replay">
          <div className="as-replay__bar as-noprint">
            <button className="as-btn as-btn--sm" onClick={() => (at >= end && setAt(start), setPlaying((p) => !p))} data-testid="replay-play">
              {playing ? '❚❚ Pause' : '▶ Play'}
            </button>
            <input type="range" min={start} max={top} step={1000} value={at} onChange={(e) => (setPlaying(false), setAt(Math.min(Number(e.target.value), end)), setPicked(null))} aria-label="Moment to show on the map" aria-valuetext={clock(at)} data-testid="replay-slider" style={{ flex: 1 }} />
            <strong className="as-mono" data-testid="replay-time">
              {clock(at)}
            </strong>
            <span className="as-small">+{formatElapsed(at - start)} · {frame.eventCount} events so far</span>
          </div>
          <p className="as-small">
            The map as recorded at {clock(at)}: {frame.annotations.length} map item{frame.annotations.length === 1 ? '' : 's'}, {frame.people.filter((p) => p.loc).length} people with a known position, {frame.drones.filter((d) => d.lat !== null).length} drone{frame.drones.length === 1 ? '' : 's'} with a position. Freshness labels are as they were at that moment.
          </p>
          <MapWorkspace
            incident={{ ...snap.incident, status: 'closed' }}
            me={snap.me}
            members={snap.members}
            groups={snap.groups}
            annotations={frame.annotations}
            drones={frame.drones}
            people={frame.people}
            observations={snap.observations.filter((o) => Date.parse(o.createdAt) <= at)}
            viewRequests={snap.viewRequests.filter((r) => Date.parse(r.createdAt) <= at)}
            selectedDroneId={null}
            onSelectDrone={() => undefined}
          />
        </section>

        <div className="as-hero" style={{ marginTop: 18 }}>
          <ActivityFeed
            events={events}
            members={snap.members}
            groups={snap.groups}
            title={`Timeline · ${events.length} events`}
            pickedSeq={picked}
            onPick={(e) => {
              setPlaying(false);
              setPicked(e.seq);
              setAt(Date.parse(e.recordedAt));
            }}
          />
          <aside className="as-stack">
            <Roster members={snap.members} meId={snap.me.id} canGrant={false} incidentId={id} readOnly />
          </aside>
        </div>
      </main>
    </Shell>
  );
}
