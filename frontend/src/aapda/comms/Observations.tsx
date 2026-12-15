import { useState } from 'react';
import type { AttachmentDTO, IncidentSnapshotDTO, ObservationDTO } from '@cockpit/protocol';
import { api } from '../api';
import { useIncident } from '../incident-store';
import { useLive } from '../live/live-store';
import { formatClock } from '../ui';
import { newClientId, usePick } from './comms-store';
import { checkFile, prepareImage, upload } from './media';
import { useLowData } from '../live/low-data';

type LocChoice = 'mine' | 'map' | 'none';
interface Picked {
  file: File;
  preview: string;
}

function Composer({ s, incidentId }: { s: IncidentSnapshotDTO; incidentId: string }) {
  const me = s.me;
  const myLoc = useLive((x) => x.locations[me.id]);
  const pick = usePick((x) => x.pick);
  const picking = usePick((x) => x.purpose);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<Picked[]>([]);
  const [loc, setLoc] = useState<LocChoice>(myLoc ? 'mine' : 'none');
  const [mapPt, setMapPt] = useState<{ latitude: number; longitude: number } | null>(null);
  const [droneId, setDroneId] = useState('');
  const [annotationId, setAnnotationId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // The moment it was seen, not when the upload finishes.
  const [observedAt, setObservedAt] = useState<string | null>(null);
  // Kept until the server accepts, so retrying after a lost response cannot create a second report.
  const [clientId, setClientId] = useState(newClientId);
  const [uploaded, setUploaded] = useState<Record<string, AttachmentDTO>>({});

  const add = (list: FileList | null) => {
    setErr(null);
    for (const f of Array.from(list ?? [])) {
      const why = checkFile(f);
      if (why) return setErr(why);
      if (files.length >= 4) return setErr('Up to 4 files per report.');
      setFiles((x) => [...x, { file: f, preview: URL.createObjectURL(f) }]);
    }
    setObservedAt((t) => t ?? new Date().toISOString());
  };

  const choosePoint = async () => {
    setLoc('map');
    const p = await pick('Click the map where you saw this.');
    if (p) setMapPt(p);
    else if (!mapPt) setLoc('none');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim() && !files.length) return setErr('Add a note, a photo or a video.');
    setErr(null);
    try {
      const atts: AttachmentDTO[] = [];
      for (const [i, p] of files.entries()) {
        // Files already uploaded in an earlier attempt are not sent again.
        let a = uploaded[p.preview];
        if (!a) {
          setBusy(`Preparing ${i + 1}/${files.length}…`);
          const blob = p.file.type.startsWith('image/') ? await prepareImage(p.file, useLowData.getState().on ? 1024 : undefined) : p.file;
          a = await upload(incidentId, blob, (f) => setBusy(`Uploading ${i + 1}/${files.length}: ${Math.round(f * 100)}%`));
          const done = a;
          setUploaded((u) => ({ ...u, [p.preview]: done }));
        }
        atts.push(a);
      }
      setBusy('Sharing…');
      const location =
        loc === 'mine' && myLoc
          ? { latitude: myLoc.latitude, longitude: myLoc.longitude, accuracyM: myLoc.accuracyM ?? null, source: myLoc.source === 'simulated' ? 'simulated' : 'gps' }
          : loc === 'map' && mapPt
            ? { ...mapPt, accuracyM: null, source: 'map' }
            : null;
      const o = await api.post<ObservationDTO>(`/api/incidents/${incidentId}/observations`, {
        clientId,
        body: body.trim(),
        observedAt: observedAt ?? new Date().toISOString(),
        location,
        droneId: droneId || null,
        annotationId: annotationId || null,
        attachmentIds: atts.map((a) => a.id),
        audience: groupId ? { type: 'groups', groupIds: [groupId] } : { type: 'all', groupIds: [] },
      });
      useIncident.getState().upsertObservation(o);
      files.forEach((f) => URL.revokeObjectURL(f.preview));
      setFiles([]);
      setUploaded({});
      setBody('');
      setObservedAt(null);
      setClientId(newClientId());
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(null);
  };

  const myGroups = s.groups.filter((g) => me.groupIds.includes(g.id) || me.role === 'owner' || me.role === 'commander');
  return (
    <form className="as-composer" onSubmit={submit} aria-label="Share a field report" data-testid="obs-composer">
      <div className="as-row as-row--tight">
        <label className="as-btn as-btn--sm as-btn--primary">
          📷 Camera
          {/* capture opens the phone's rear camera directly; on a laptop it falls back to a file picker. */}
          <input type="file" accept="image/*,video/*" capture="environment" hidden onChange={(e) => (add(e.target.files), (e.target.value = ''))} data-testid="obs-camera" />
        </label>
        <label className="as-btn as-btn--sm">
          Photo or video from device
          <input type="file" accept="image/jpeg,image/png,image/webp,image/*,video/mp4,video/quicktime,video/webm" multiple hidden onChange={(e) => (add(e.target.files), (e.target.value = ''))} data-testid="obs-file" />
        </label>
      </div>
      {files.length > 0 && (
        <div className="as-thumbs">
          {files.map((f, i) => (
            <figure key={f.preview} className="as-thumb">
              {f.file.type.startsWith('video/') ? <video src={f.preview} muted playsInline /> : <img src={f.preview} alt={`Selected ${i + 1}`} />}
              <button type="button" className="as-linkbtn" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                Remove
              </button>
            </figure>
          ))}
        </div>
      )}
      <textarea className="as-textarea" rows={2} maxLength={2000} value={body} onChange={(e) => (setBody(e.target.value), setObservedAt((t) => t ?? new Date().toISOString()))} placeholder="What do you see?" data-testid="obs-body" />
      <fieldset className="as-fieldset">
        <legend className="as-label">Where</legend>
        <div className="as-row as-row--tight">
          <label className="as-radio" title={myLoc ? '' : 'Turn on location sharing first'}>
            <input type="radio" name="obsloc" disabled={!myLoc} checked={loc === 'mine'} onChange={() => setLoc('mine')} /> My position{myLoc?.source === 'simulated' ? ' (SIM)' : ''}
          </label>
          <label className="as-radio">
            <input type="radio" name="obsloc" checked={loc === 'map'} onChange={() => void choosePoint()} data-testid="obs-loc-map" /> {picking ? 'Click the map…' : mapPt ? `Map point ${mapPt.latitude.toFixed(5)}, ${mapPt.longitude.toFixed(5)}` : 'Pick on map'}
          </label>
          <label className="as-radio">
            <input type="radio" name="obsloc" checked={loc === 'none'} onChange={() => setLoc('none')} /> No location
          </label>
        </div>
      </fieldset>
      <div className="as-row as-row--tight">
        {s.incident.drones.length > 0 && (
          <label className="as-radio">
            Drone{' '}
            <select className="as-select as-select--sm" value={droneId} onChange={(e) => setDroneId(e.target.value)} data-testid="obs-drone">
              <option value="">none</option>
              {s.incident.drones.map((d) => (
                <option key={d}>{d}</option>
              ))}
            </select>
          </label>
        )}
        {s.annotations.length > 0 && (
          <label className="as-radio">
            About{' '}
            <select className="as-select as-select--sm" value={annotationId} onChange={(e) => setAnnotationId(e.target.value)}>
              <option value="">no map item</option>
              {s.annotations.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.props.label || a.kind.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="as-radio">
          Share with{' '}
          <select className="as-select as-select--sm" value={groupId} onChange={(e) => setGroupId(e.target.value)} data-testid="obs-audience">
            <option value="">everyone</option>
            {myGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} only
              </option>
            ))}
          </select>
        </label>
        <button className="as-btn as-btn--sm as-btn--primary" disabled={!!busy} data-testid="obs-send">
          {busy ?? 'Share report'}
        </button>
      </div>
      {err && (
        <p className="as-error" role="alert" data-testid="obs-error">
          {err}
        </p>
      )}
    </form>
  );
}

/** In low-data mode, photos and videos load only when tapped (their size is shown first). */
function Media({ a, alt }: { a: AttachmentDTO; alt: string }) {
  const lowData = useLowData((x) => x.on);
  const [load, setLoad] = useState(false);
  const video = a.contentType.startsWith('video/');
  if (lowData && !load)
    return (
      <button className="as-btn as-btn--sm" onClick={() => setLoad(true)} data-testid="obs-media-load">
        Load {video ? 'video' : 'photo'} ({Math.max(1, Math.round(a.sizeBytes / 1024))} KB)
      </button>
    );
  return video ? (
    <video className="as-media" src={a.url} controls playsInline preload={lowData ? 'none' : 'metadata'} data-testid="obs-media" />
  ) : (
    <a href={a.url} target="_blank" rel="noreferrer">
      <img className="as-media" src={a.url} alt={alt} loading="lazy" data-testid="obs-media" />
    </a>
  );
}

export function ObservationItem({ o, s }: { o: ObservationDTO; s: IncidentSnapshotDTO }) {
  const author = s.members.find((m) => m.id === o.authorId)?.displayName ?? 'Someone';
  const ann = o.annotationId ? s.annotations.find((a) => a.id === o.annotationId) : null;
  return (
    <li className="as-obs" data-testid="obs" data-id={o.id}>
      <div className="as-msg__head">
        <span className="as-tag">Report</span>
        <strong>{o.authorId === s.me.id ? 'You' : author}</strong>
        {o.audience.type === 'groups' && <span className="as-small">→ {o.audience.groupIds.map((g) => s.groups.find((x) => x.id === g)?.name ?? 'a group').join(', ')} only</span>}
        <time className="as-small" dateTime={o.observedAt} title={`Shared ${o.createdAt}`}>
          seen {formatClock(o.observedAt)}
        </time>
      </div>
      {o.body && <p className="as-msg__body">{o.body}</p>}
      {o.attachments.length > 0 && (
        <div className="as-thumbs">
          {o.attachments.map((a) => (
            <Media key={a.id} a={a} alt={o.body || 'Field photo'} />
          ))}
        </div>
      )}
      <p className="as-small as-mono">
        {o.location ? `📍 ${o.location.latitude.toFixed(5)}, ${o.location.longitude.toFixed(5)} (${o.location.source === 'map' ? 'picked on map' : o.location.source === 'simulated' ? 'SIM position' : `GPS${o.location.accuracyM ? ` ±${Math.round(o.location.accuracyM)} m` : ''}`})` : 'No location'}
        {o.droneId && ` · ✈ ${o.droneId}`}
        {ann && ` · about "${ann.props.label || ann.kind}"`}
      </p>
    </li>
  );
}

export function Observations({ s, incidentId, canSend }: { s: IncidentSnapshotDTO; incidentId: string; canSend: boolean }) {
  return (
    <div className="as-stack" data-testid="observations">
      {canSend && <Composer s={s} incidentId={incidentId} />}
      <ol className="as-msgs" aria-live="polite">
        {s.observations
          .slice()
          .reverse()
          .map((o) => (
            <ObservationItem key={o.id} o={o} s={s} />
          ))}
        {s.observations.length === 0 && <li className="as-muted">No field reports yet.</li>}
      </ol>
    </div>
  );
}
