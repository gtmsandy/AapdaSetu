import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Footer, Shell } from '../ui';

const PROMISES = [
  { code: 'G1', title: 'In within seconds', body: 'A link through any channel. A name. No account, no install, and access to this incident only.' },
  { code: 'G2', title: 'One live picture', body: 'Drones, people, zones and hazards on one map that every participant sees the same way.' },
  { code: 'G3', title: 'Everyone contributes', body: 'What a crew sees on the ground reaches the commander and the drone team as easily as the drone view reaches them.' },
  { code: 'G4', title: 'Honest about age', body: 'Every live value says whether it is live, delayed, stale, disconnected or unavailable. A frozen feed never looks live.' },
  { code: 'G5', title: 'Works at the fire line', body: 'Large targets on phones, a priority lane for orders on weak networks, automatic recovery when signal returns.' },
  { code: 'G6', title: 'Nothing is lost', body: 'An ordered, timestamped record that late joiners can catch up from and reviewers can replay. Closed means read-only.' },
];

/** Accepts a full invite link (any host), a /join/… path, or just the code. */
export function tokenFromInvite(text: string): string | null {
  const t = text.trim();
  const m = t.match(/\/join\/([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null;
}

function JoinByLink() {
  const nav = useNavigate();
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const token = tokenFromInvite(text);
    if (!token) return setErr('That does not look like an invite link. It should contain /join/ followed by a long code.');
    nav(`/join/${token}`);
  };
  return (
    <form className="as-card" onSubmit={submit} aria-labelledby="join-link-title" data-testid="landing-join">
      <span className="as-label">↳ Responder</span>
      <h2 id="join-link-title" className="as-card__title">Got a link?</h2>
      <p className="as-muted as-small" style={{ margin: 0 }}>
        Tap the link you were sent, or paste it here. Type your name, pick what you do, and you are in. Nothing to install.
      </p>
      <label className="as-field" style={{ marginTop: 12 }}>
        <span className="as-sr">Invite link</span>
        <input className="as-input" value={text} onChange={(e) => (setText(e.target.value), setErr(null))} placeholder="Paste the invite link" inputMode="url" autoComplete="off" data-testid="landing-join-input" />
      </label>
      {err && (
        <p className="as-error as-small" role="alert">
          {err}
        </p>
      )}
      <button className="as-btn as-btn--primary" style={{ marginTop: 10 }} disabled={!text.trim()} data-testid="landing-join-go">
        Join the incident →
      </button>
    </form>
  );
}

export function LandingPage() {
  return (
    <Shell>
      <main className="as-page">
        <section className="as-hero" aria-labelledby="hero-title">
          <div>
            <p className="as-eyebrow">AapdaSetu · live incident response</p>
            <h1 id="hero-title" className="as-h1">
              The drone sees it first. Now everyone can.
            </h1>
            <p className="as-lede">
              A shared live space for everyone working an emergency. Fire, police, paramedics, utility crews and the drone team join in seconds and work from the same
              map, the same drone feeds and the same record, with every piece of information honest about how old it is.
            </p>
            <div className="as-grid-2" style={{ marginTop: 28 }}>
              <Link to="/owner" className="as-card" data-testid="landing-start">
                <span className="as-label">⌂ Incident owner</span>
                <h2 className="as-card__title">Start an incident</h2>
                <p className="as-muted as-small" style={{ margin: 0 }}>
                  Pick the drones, mark the location, then send one link to everyone who needs to be in.
                </p>
                <span className="as-card__cta">Open the owner workspace →</span>
              </Link>
              <JoinByLink />
            </div>
            <p className="as-muted as-small" style={{ marginTop: 16 }}>
              Built for the moments that matter: who is where, which tank, did the order land, is that still true, and what happened when.
            </p>
          </div>

          <aside className="as-card" aria-label="What this product will not do">
            <span className="as-label">Ground rules</span>
            <h2 className="as-card__title">Shows the drones. Never flies them.</h2>
            <div style={{ height: 6, background: 'rgb(var(--ultramarine))', margin: '12px 0 16px' }} aria-hidden="true" />
            <ul className="as-list as-small">
              <li>Drone control stays in Cockpit. Requests go to a human operator.</li>
              <li>No permanent accounts or organisations. Access ends when the incident does.</li>
              <li>Old or disconnected information is labelled, never shown as live.</li>
              <li>The closed record cannot be edited, by anyone.</li>
            </ul>
          </aside>
        </section>

        <hr className="as-rule" />
        <div className="as-section-head">
          <h2 className="as-h2">What every incident carries</h2>
          <span className="as-label">Six goals · one product</span>
        </div>
        <div className="as-grid-3">
          {PROMISES.map((p) => (
            <article key={p.code} className="as-card as-card--flat" data-spine={p.code === 'G4' ? 'warn' : p.code === 'G6' ? 'ink' : 'accent'}>
              <span className="as-label">{p.code}</span>
              <h3 className="as-card__title">{p.title}</h3>
              <p className="as-muted as-small" style={{ margin: 0 }}>
                {p.body}
              </p>
            </article>
          ))}
        </div>
      </main>
      <Footer />
    </Shell>
  );
}
