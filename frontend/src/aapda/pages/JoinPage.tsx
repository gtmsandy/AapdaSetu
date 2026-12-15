import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, joinKeyFor } from '../api';
import { INCIDENT_TYPE_LABEL, Shell, formatElapsed, profileMeta, useNow } from '../ui';

interface Preview {
  kind: 'participant' | 'reviewer';
  incident: { id: string; title: string; type: string; status: string; createdAt: string };
  profiles: string[];
}

export function JoinPage() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const now = useNow();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'invalid'>('loading');
  const [name, setName] = useState(() => localStorage.getItem('aapda.displayName') ?? '');
  const [profile, setProfile] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<Preview>(`/api/join/${encodeURIComponent(token)}`)
      .then((p) => {
        setPreview(p);
        if (p.kind === 'reviewer') setProfile('reviewer');
        setState('ready');
      })
      .catch(() => setState('invalid'));
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !preview || !profile) return; // a second tap while joining does nothing
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ incidentId: string; role: string }>(`/api/join/${encodeURIComponent(token)}`, { displayName: name.trim(), profile, joinKey: joinKeyFor(token) });
      localStorage.setItem('aapda.displayName', name.trim());
      nav(r.role === 'reviewer' ? `/review/${r.incidentId}` : `/i/${r.incidentId}`, { replace: true });
    } catch (x) {
      setErr(x instanceof ApiError && x.code === 'rate_limited' ? 'Too many attempts from this network. Wait a minute and try again.' : (x as Error).message);
      setBusy(false);
    }
  };

  return (
    <Shell nav={false}>
      <main className="as-page" style={{ maxWidth: 720 }}>
        {state === 'loading' && <p className="as-muted">Checking your link…</p>}
        {state === 'invalid' && (
          <section className="as-card" data-spine="danger" role="alert" data-testid="join-invalid">
            <span className="as-label">Link not valid</span>
            <h1 className="as-card__title">This link does not open an incident any more.</h1>
            <p className="as-muted">It may have been revoked, expired, or the incident has been closed. Ask whoever sent it for a new one.</p>
          </section>
        )}
        {state === 'ready' && preview && (
          <form onSubmit={submit} className="as-stack" aria-labelledby="join-title">
            <p className="as-eyebrow">{preview.kind === 'reviewer' ? 'Review access' : "You've been invited to a live incident"}</p>
            <section className="as-card" data-spine={preview.kind === 'reviewer' ? 'ink' : 'danger'}>
              <span className="as-label">
                {INCIDENT_TYPE_LABEL[preview.incident.type] ?? preview.incident.type} ·{' '}
                {preview.incident.status === 'active' ? `running ${formatElapsed(now - new Date(preview.incident.createdAt).getTime())}` : 'closed'}
              </span>
              <h1 id="join-title" className="as-card__title" style={{ fontSize: 26 }} data-testid="join-incident-title">
                {preview.incident.title}
              </h1>
              <p className="as-muted as-small" style={{ margin: 0 }}>
                {preview.kind === 'reviewer'
                  ? 'Read-only access to the full record of this incident.'
                  : 'No account and nothing to install. You will see the live map, drones and messages for this incident only.'}
              </p>
            </section>

            <div className="as-field">
              <label className="as-label" htmlFor="join-name">
                Your name, as others should see it
              </label>
              <input
                id="join-name"
                className="as-input"
                autoComplete="name"
                placeholder="e.g. Ravi, Engine 3 crew lead"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                data-testid="join-name"
              />
            </div>

            {preview.kind === 'participant' && (
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="as-label" style={{ marginBottom: 8 }}>
                  What do you do here?
                </legend>
                <div className="as-chips" role="radiogroup" aria-label="Your role at the incident">
                  {preview.profiles.map((p) => {
                    const m = profileMeta(p);
                    return (
                      <button
                        type="button"
                        key={p}
                        role="radio"
                        aria-checked={profile === p}
                        className="as-chip"
                        onClick={() => setProfile(p)}
                        data-testid={`join-profile-${p}`}
                      >
                        <span className="as-chip__glyph as-label" aria-hidden="true">
                          {m.code}
                        </span>
                        <span>
                          {m.label}
                          <span className="as-hint" style={{ display: 'block', fontFamily: 'var(--f-body)', fontWeight: 400, fontSize: 13 }}>
                            {m.blurb}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="as-hint">This is a label for others. The incident owner decides who leads.</p>
              </fieldset>
            )}

            {err && (
              <p className="as-error" role="alert">
                {err}
              </p>
            )}
            <button className="as-btn as-btn--primary as-btn--block" style={{ minHeight: 56, fontSize: 14 }} disabled={busy || !name.trim() || !profile} aria-busy={busy} data-testid="join-submit">
              {busy ? 'Joining…' : preview.kind === 'reviewer' ? 'Open the record' : 'Join the incident'}
            </button>
          </form>
        )}
      </main>
    </Shell>
  );
}
