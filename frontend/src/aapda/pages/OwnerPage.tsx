import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DeviceInfo, IncidentDTO } from '@cockpit/protocol';
import { api, ApiError } from '../api';
import { Footer, INCIDENT_TYPE_LABEL, Pill, Shell, formatElapsed, useNow } from '../ui';

const DEFAULT_LOCATION = { latitude: 18.5613, longitude: 73.6944 };

function Login({ onDone }: { onDone: () => void }) {
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post('/api/owner/login', { accessKey: key });
      onDone();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="as-card" style={{ maxWidth: 520 }} onSubmit={submit} aria-labelledby="login-title">
      <span className="as-label">Operator access</span>
      <h2 id="login-title" className="as-card__title">
        Unlock the owner workspace
      </h2>
      <p className="as-muted as-small">Incident owners are the drone operator's own staff. Enter the operator access key configured for this deployment.</p>
      <div className="as-field">
        <label className="as-label" htmlFor="owner-key">
          Access key
        </label>
        <input id="owner-key" className="as-input" type="password" autoComplete="current-password" value={key} onChange={(e) => setKey(e.target.value)} aria-invalid={!!err} required data-testid="owner-key" />
        {err && (
          <span className="as-error" role="alert">
            {err}
          </span>
        )}
      </div>
      <button className="as-btn as-btn--primary" style={{ marginTop: 14 }} disabled={busy || !key} data-testid="owner-login">
        {busy ? 'Checking…' : 'Unlock'}
      </button>
    </form>
  );
}

function CreateIncident() {
  const nav = useNavigate();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [form, setForm] = useState({ title: '', type: 'fire', label: '', lat: String(DEFAULT_LOCATION.latitude), lon: String(DEFAULT_LOCATION.longitude), ownerName: '', drones: [] as string[] });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Location: detected from this device on open; the owner can re-detect or type it if needed.
  const [geo, setGeo] = useState<{ state: 'locating' | 'found' | 'failed' | 'manual'; text: string }>({ state: 'locating', text: 'Finding your location…' });
  const detect = () => {
    if (!navigator.geolocation) return setGeo({ state: 'failed', text: 'This browser cannot detect location. Enter it below.' });
    setGeo({ state: 'locating', text: 'Finding your location…' });
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setForm((f) => ({ ...f, lat: p.coords.latitude.toFixed(6), lon: p.coords.longitude.toFixed(6) }));
        setGeo({ state: 'found', text: `Detected from this device (±${Math.round(p.coords.accuracy)} m)` });
      },
      (e) =>
        setGeo({
          state: 'failed',
          text: e.code === e.PERMISSION_DENIED ? 'Location permission was refused. Allow it in the browser and press Detect, or enter it below.' : 'Could not get a location fix. Press Detect to try again, or enter it below.',
        }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 }
    );
  };
  useEffect(detect, []);

  useEffect(() => {
    api
      .get<{ devices: DeviceInfo[] }>('/api/devices')
      .then((r) => setDevices(r.devices.filter((d) => d.type === 'drone')))
      .catch(() => setErr('Could not reach the drone simulator. You can still create the incident and attach drones later.'));
  }, []);

  const toggleDrone = (id: string) => setForm((f) => ({ ...f, drones: f.drones.includes(id) ? f.drones.filter((d) => d !== id) : [...f.drones, id] }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const { incident } = await api.post<{ incident: IncidentDTO }>('/api/incidents', {
        title: form.title,
        type: form.type,
        location: { latitude: Number(form.lat), longitude: Number(form.lon), label: form.label || null },
        drones: form.drones,
        ownerName: form.ownerName,
      });
      nav(`/i/${incident.id}`);
    } catch (x) {
      setErr(x instanceof ApiError && x.code === 'invalid_input' ? 'Check the fields: title needs 3+ characters and coordinates must be numbers.' : (x as Error).message);
      setBusy(false);
    }
  };

  return (
    <form className="as-card" data-spine="accent" onSubmit={submit} aria-labelledby="create-title">
      <span className="as-label">New incident</span>
      <h2 id="create-title" className="as-card__title">
        Start an incident
      </h2>
      <div className="as-stack" style={{ marginTop: 12 }}>
        <div className="as-field">
          <label className="as-label" htmlFor="inc-title">
            What is happening
          </label>
          <input id="inc-title" className="as-input" placeholder="Fire at warehouse 4, chemical storage site" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required minLength={3} data-testid="incident-title" />
        </div>
        <div className="as-grid-2">
          <div className="as-field">
            <label className="as-label" htmlFor="inc-type">
              Type
            </label>
            <select id="inc-type" className="as-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} data-testid="incident-type">
              {Object.entries(INCIDENT_TYPE_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div className="as-field">
            <label className="as-label" htmlFor="inc-owner">
              Your name
            </label>
            <input id="inc-owner" className="as-input" placeholder="Asha, site ops lead" value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} required data-testid="owner-name" />
          </div>
        </div>
        <div className="as-field">
          <label className="as-label" htmlFor="inc-label">
            Location name
          </label>
          <input id="inc-label" className="as-input" placeholder="Main gate, Plot 7" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} data-testid="incident-location-label" />
        </div>
        <div className="as-row" style={{ justifyContent: 'space-between', gap: 8 }} data-testid="incident-geo" data-state={geo.state}>
          <span className={`as-small${geo.state === 'failed' ? ' as-warnText' : ''}`} role="status">
            📍 {geo.state === 'found' || geo.state === 'manual' ? `${form.lat}, ${form.lon} · ` : ''}
            {geo.text}
          </span>
          <button type="button" className="as-btn as-btn--sm" onClick={detect} disabled={geo.state === 'locating'} data-testid="incident-detect">
            {geo.state === 'locating' ? 'Locating…' : 'Detect my location'}
          </button>
        </div>
        <details open={geo.state === 'failed'}>
          <summary className="as-label">Enter coordinates manually</summary>
        <div className="as-grid-2" style={{ marginTop: 8 }}>
          <div className="as-field">
            <label className="as-label" htmlFor="inc-lat">
              Latitude
            </label>
            <input id="inc-lat" className="as-input as-mono" inputMode="decimal" value={form.lat} onChange={(e) => (setForm({ ...form, lat: e.target.value }), setGeo({ state: 'manual', text: 'Entered by hand' }))} required data-testid="incident-lat" />
          </div>
          <div className="as-field">
            <label className="as-label" htmlFor="inc-lon">
              Longitude
            </label>
            <input id="inc-lon" className="as-input as-mono" inputMode="decimal" value={form.lon} onChange={(e) => (setForm({ ...form, lon: e.target.value }), setGeo({ state: 'manual', text: 'Entered by hand' }))} required data-testid="incident-lon" />
          </div>
        </div>
        </details>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="as-label" style={{ marginBottom: 8 }}>
            Drones in this incident
          </legend>
          <div className="as-chips" role="group">
            {devices.map((d) => (
              <button
                type="button"
                key={d.id}
                className="as-chip"
                role="checkbox"
                aria-checked={form.drones.includes(d.id)}
                onClick={() => toggleDrone(d.id)}
                data-testid={`incident-drone-${d.id}`}
              >
                <span className="as-chip__glyph" aria-hidden="true">
                  {form.drones.includes(d.id) ? '■' : '□'}
                </span>
                {d.name}
              </button>
            ))}
            {devices.length === 0 && <span className="as-hint">No drones reported by the simulator yet.</span>}
          </div>
        </fieldset>
        {err && (
          <p className="as-error" role="alert">
            {err}
          </p>
        )}
        <button className="as-btn as-btn--primary" disabled={busy} data-testid="incident-create">
          {busy ? 'Starting…' : 'Start incident'}
        </button>
      </div>
    </form>
  );
}

function IncidentList({ incidents }: { incidents: IncidentDTO[] }) {
  const nav = useNavigate();
  const now = useNow();
  const [err, setErr] = useState<string | null>(null);
  const open = async (i: IncidentDTO) => {
    try {
      await api.post(`/api/owner/incidents/${i.id}/enter`);
      nav(i.status === 'active' ? `/i/${i.id}` : `/review/${i.id}`);
    } catch (x) {
      setErr((x as Error).message);
    }
  };
  if (!incidents.length) return <p className="as-muted">No incidents yet.</p>;
  return (
    <div className="as-stack">
      {err && <p className="as-error">{err}</p>}
      {incidents.map((i) => (
        <article key={i.id} className="as-card as-card--flat" data-spine={i.status === 'active' ? 'danger' : 'muted'} data-testid={`owner-incident-${i.id}`}>
          <div className="as-row" style={{ justifyContent: 'space-between' }}>
            <span className="as-label">{INCIDENT_TYPE_LABEL[i.type] ?? i.type}</span>
            {i.status === 'active' ? (
              <Pill tone="danger">Active · {formatElapsed(now - new Date(i.createdAt).getTime())}</Pill>
            ) : (
              <Pill tone="muted" ring>
                Closed
              </Pill>
            )}
          </div>
          <h3 className="as-card__title">{i.title}</h3>
          <p className="as-muted as-small" style={{ margin: 0 }}>
            {i.location.label ?? `${i.location.latitude.toFixed(4)}, ${i.location.longitude.toFixed(4)}`} · {i.drones.length} drone{i.drones.length === 1 ? '' : 's'} · started{' '}
            {new Date(i.createdAt).toLocaleString()}
          </p>
          <button className="as-btn as-btn--sm" style={{ marginTop: 12 }} onClick={() => open(i)}>
            {i.status === 'active' ? 'Open workspace →' : 'Review record →'}
          </button>
        </article>
      ))}
    </div>
  );
}

export function OwnerPage() {
  const [state, setState] = useState<'checking' | 'locked' | 'open'>('checking');
  const [incidents, setIncidents] = useState<IncidentDTO[]>([]);
  const load = async () => {
    const me = await api.get<{ operator: boolean }>('/api/owner/me');
    if (!me.operator) return setState('locked');
    setIncidents((await api.get<{ incidents: IncidentDTO[] }>('/api/owner/incidents')).incidents);
    setState('open');
  };
  useEffect(() => {
    void load().catch(() => setState('locked'));
  }, []);

  return (
    <Shell
      right={
        state === 'open' ? (
          <button className="as-btn as-btn--sm" onClick={() => api.post('/api/owner/logout').then(() => setState('locked'))}>
            Sign out
          </button>
        ) : undefined
      }
    >
      <main className="as-page">
        <p className="as-eyebrow">Owner workspace</p>
        <h1 className="as-h1">Bring the right people in, fast.</h1>
        {state === 'checking' && <p className="as-muted">Loading…</p>}
        {state === 'locked' && <Login onDone={() => void load()} />}
        {state === 'open' && (
          <div className="as-hero">
            <CreateIncident />
            <section aria-labelledby="list-title">
              <div className="as-section-head">
                <h2 id="list-title" className="as-h2">
                  Incidents
                </h2>
                <span className="as-label">{incidents.filter((i) => i.status === 'active').length} active</span>
              </div>
              <IncidentList incidents={incidents} />
            </section>
          </div>
        )}
      </main>
      <Footer />
    </Shell>
  );
}
