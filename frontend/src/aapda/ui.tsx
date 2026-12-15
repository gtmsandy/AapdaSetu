import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink } from 'react-router-dom';
import './theme.css';

// ------------------------------------------------------------------ profiles

export const PROFILE_META: Record<string, { label: string; code: string; blurb: string }> = {
  owner: { label: 'Incident owner', code: 'OWN', blurb: 'Started this incident' },
  commander: { label: 'Commander', code: 'CMD', blurb: 'Leads the response' },
  drone_operator: { label: 'Drone operator', code: 'OPS', blurb: 'Flies or watches the drones' },
  firefighter: { label: 'Firefighter', code: 'FIR', blurb: 'Fire crews and command' },
  police: { label: 'Police', code: 'POL', blurb: 'Perimeter, roads, access' },
  paramedic: { label: 'Paramedic', code: 'MED', blurb: 'Casualties and staging' },
  utility_hazmat: { label: 'Utility / Hazmat', code: 'HAZ', blurb: 'Gas, power, chemicals' },
  site_security: { label: 'Site security', code: 'SEC', blurb: 'Site staff and plant knowledge' },
  remote: { label: 'Remote participant', code: 'RMT', blurb: 'Ops centre, HQ, management' },
  reviewer: { label: 'Reviewer', code: 'REV', blurb: 'Read-only record' },
};
export const profileMeta = (p: string) => PROFILE_META[p] ?? { label: p, code: p.slice(0, 3).toUpperCase(), blurb: '' };

export const INCIDENT_TYPE_LABEL: Record<string, string> = {
  fire: 'Fire',
  hazmat: 'Hazardous materials',
  search_rescue: 'Search and rescue',
  flood: 'Flood',
  security_breach: 'Security breach',
  structural_collapse: 'Structural collapse',
  other: 'Other',
};

export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', commander: 'Commander', participant: 'Participant', reviewer: 'Reviewer' };

// ------------------------------------------------------------------ hooks

/** Ticks every `ms` so time-based labels (elapsed, freshness) change even when no data arrives. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function initials(name: string): string {
  // Words only: "Asha (site ops lead)" -> "AS", not "A(".
  return name
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

// ------------------------------------------------------------------ shell

type Theme = 'light' | 'dark';
function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('aapda.theme') as Theme) ?? 'light');
  useEffect(() => localStorage.setItem('aapda.theme', theme), [theme]);
  return [theme, () => setTheme((t) => (t === 'light' ? 'dark' : 'light'))];
}

export function BrandMark() {
  return (
    <svg className="as-brand__mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M4 23 Q16 7 28 23" fill="none" stroke="rgb(var(--ultramarine))" strokeWidth="2.5" />
      <path d="M4 23 H28" stroke="currentColor" strokeWidth="2" />
      <circle cx="16" cy="12" r="2.6" fill="rgb(var(--rust))" />
    </svg>
  );
}

export function Shell({ children, right, nav = true }: { children: ReactNode; right?: ReactNode; nav?: boolean }) {
  const [theme, toggle] = useTheme();
  return (
    <div className="as-app" data-theme={theme}>
      <header className="as-topbar">
        <Link to="/" className="as-brand" aria-label="AapdaSetu home">
          <BrandMark />
          <span className="as-brand__name">AapdaSetu</span>
          <span className="as-brand__by">IncidentSync</span>
        </Link>
        {nav && (
          <nav className="as-nav" aria-label="Primary">
            <NavLink to="/" end>
              Overview
            </NavLink>
            <NavLink to="/owner">Owner</NavLink>
            <NavLink to="/cockpit">Cockpit</NavLink>
          </nav>
        )}
        <div className="as-topbar__right">
          {right}
          <button className="as-btn as-btn--sm" onClick={toggle} aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}>
            {theme === 'light' ? '◐ Dark' : '◑ Light'}
          </button>
        </div>
      </header>
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ small components

export type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'muted' | 'solid';

export function Pill({ tone, children, ring, testId, label, state }: { tone: Tone; children: ReactNode; ring?: boolean; testId?: string; label?: string; state?: string }) {
  return (
    <span className={`as-pill as-pill--${tone}`} data-testid={testId} data-state={state} aria-label={label}>
      <span className={`as-pill__dot${ring ? ' as-pill__dot--ring' : ''}`} aria-hidden="true" />
      {children}
    </span>
  );
}

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button, input, [tabindex]')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="as-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="as-card as-dialog" role="dialog" aria-modal="true" aria-labelledby="as-dialog-title">
        <h2 id="as-dialog-title" className="as-h2" style={{ marginBottom: 12 }}>
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body
  );
}

export function Footer() {
  return (
    <footer className="as-footer">
      <span className="as-label">AapdaSetu · live incident response on the FlytBase cockpit simulator</span>
      <span className="as-label">Drone control stays in Cockpit · this product only shows drone state</span>
    </footer>
  );
}
