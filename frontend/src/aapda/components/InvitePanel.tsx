import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import type { InvitationDTO } from '@cockpit/protocol';
import { api } from '../api';
import { Pill, formatClock } from '../ui';

/**
 * The server stores only a hash of each invite token, so the readable link exists once: in the
 * response to whoever created it. We keep it in this browser (per incident) so the owner can show
 * and re-share the same link for the whole incident.
 */
interface Saved {
  url: string;
  invitationId: string;
  createdAt: string;
}
const KEY = (incidentId: string, kind: 'participant' | 'reviewer') => `aapda:invite:${incidentId}:${kind}`;
const load = (incidentId: string, kind: 'participant' | 'reviewer'): Saved | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY(incidentId, kind)) ?? 'null');
  } catch {
    return null;
  }
};
const usable = (s: Saved | null, invitations: InvitationDTO[]) => {
  if (!s) return false;
  const inv = invitations.find((i) => i.id === s.invitationId);
  // Not in the list yet (just created) counts as usable; revoked or expired does not.
  return !inv || (!inv.revokedAt && new Date(inv.expiresAt).getTime() > Date.now());
};

async function createLink(incidentId: string, kind: 'participant' | 'reviewer', label: string | null): Promise<Saved> {
  const r = await api.post<{ path: string; invitation: InvitationDTO }>(`/api/incidents/${incidentId}/invitations`, {
    kind,
    label,
    // Valid until the incident closes (closing revokes it), capped at 14 days.
    ttlHours: 24 * 14,
  });
  const saved = { url: `${window.location.origin}${r.path}`, invitationId: r.invitation.id, createdAt: r.invitation.createdAt };
  localStorage.setItem(KEY(incidentId, kind), JSON.stringify(saved));
  return saved;
}

function LinkBox({ saved, testId }: { saved: Saved; testId: string }) {
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  useEffect(() => {
    setCopied(false);
    void QRCode.toDataURL(saved.url, { margin: 1, width: 336, errorCorrectionLevel: 'M' }).then(setQr);
  }, [saved.url]);
  const copy = async () => {
    await navigator.clipboard?.writeText(saved.url).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  const share = async () => {
    try {
      await navigator.share({ title: 'Join the incident', text: 'Open this link to join the incident (no account needed):', url: saved.url });
    } catch {
      /* cancelled */
    }
  };
  return (
    <div className="as-stack" style={{ gap: 8 }}>
      <div className="as-linkbox" data-testid={testId}>
        {saved.url}
      </div>
      <div className="as-row as-row--tight">
        <button type="button" className="as-btn as-btn--sm as-btn--primary" onClick={copy} data-testid={`${testId}-copy`}>
          {copied ? '✓ Copied' : 'Copy link'}
        </button>
        {'share' in navigator && (
          <button type="button" className="as-btn as-btn--sm" onClick={share}>
            Share…
          </button>
        )}
        <button type="button" className="as-btn as-btn--sm" onClick={() => setShowQr((x) => !x)} aria-expanded={showQr}>
          {showQr ? 'Hide QR' : 'Show QR'}
        </button>
      </div>
      {showQr && qr && <img className="as-qr" src={qr} alt="QR code for the invite link" />}
    </div>
  );
}

/** Always-visible invite link for the owner: one link for the whole incident. */
export function InviteLink({ incidentId, invitations, active }: { incidentId: string; invitations: InvitationDTO[]; active: boolean }) {
  const [saved, setSaved] = useState<Saved | null>(() => load(incidentId, 'participant'));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const auto = useRef(false);
  const ok = usable(saved, invitations);
  const otherValid = invitations.some((i) => i.kind === 'participant' && !i.revokedAt && new Date(i.expiresAt).getTime() > Date.now() && i.id !== saved?.invitationId);

  const make = async () => {
    setBusy(true);
    setErr(null);
    try {
      setSaved(await createLink(incidentId, 'participant', 'Incident link'));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // A new incident gets its link straight away, so there is something to send from the first second.
  useEffect(() => {
    if (auto.current || !active || ok) return;
    if (invitations.some((i) => i.kind === 'participant')) return; // made earlier, maybe on another device
    auto.current = true;
    void make();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ok, invitations.length]);

  if (!active && !ok) return null;
  return (
    <section className="as-card as-card--flat" data-spine="accent" aria-labelledby="invite-link-title" data-testid="invite-link-section">
      <div className="as-section-head">
        <h2 id="invite-link-title" className="as-label" style={{ margin: 0 }}>
          ↗ Invite link
        </h2>
        {ok && saved && <span className="as-small as-muted">made {formatClock(saved.createdAt)}</span>}
      </div>
      {ok && saved ? (
        <>
          <p className="as-small as-muted" style={{ margin: '4px 0 8px' }}>
            One link for everyone. Send it by SMS, WhatsApp or QR. It opens this incident only and stops working when you close it.
          </p>
          <LinkBox saved={saved} testId="invite-url" />
        </>
      ) : busy ? (
        <p className="as-small">Making the link…</p>
      ) : (
        <>
          <p className="as-small" style={{ margin: '4px 0 8px' }}>
            {saved
              ? 'This link was revoked or has expired.'
              : otherValid
                ? 'A link was made on another device. Links are stored only as a fingerprint, so it cannot be shown here.'
                : 'No link yet.'}
          </p>
          <button className="as-btn as-btn--primary as-btn--sm" onClick={make} data-testid="invite-create">
            {otherValid ? 'Make a link on this device' : 'Make the invite link'}
          </button>
        </>
      )}
      {err && <p className="as-error">{err}</p>}
    </section>
  );
}

/** Owner tools: read-only reviewer link and the list of links issued (with revoke). */
export function InvitePanel({ incidentId, invitations, active }: { incidentId: string; invitations: InvitationDTO[]; active: boolean }) {
  const [reviewer, setReviewer] = useState<Saved | null>(() => load(incidentId, 'reviewer'));
  const [err, setErr] = useState<string | null>(null);
  const makeReviewer = async () => {
    setErr(null);
    try {
      setReviewer(await createLink(incidentId, 'reviewer', 'Reviewer'));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section aria-labelledby="invite-title" className="as-card as-card--flat" data-spine="muted">
      <h2 id="invite-title" className="as-label" style={{ margin: 0 }}>
        Reviewer access and issued links
      </h2>
      <p className="as-muted as-small">A reviewer link is read-only: it can see and replay the whole record, during or after the incident, and change nothing.</p>
      {reviewer && usable(reviewer, invitations) ? (
        <LinkBox saved={reviewer} testId="invite-url-reviewer" />
      ) : (
        <button className="as-btn as-btn--sm" onClick={makeReviewer} data-testid="invite-create-reviewer">
          Make a read-only reviewer link
        </button>
      )}
      {err && <p className="as-error">{err}</p>}

      {invitations.length > 0 && (
        <>
          <hr className="as-rule" style={{ margin: '14px 0 8px' }} />
          <ul className="as-list as-small" aria-label="Links issued">
            {invitations.map((i) => {
              const expired = new Date(i.expiresAt).getTime() < Date.now();
              return (
                <li key={i.id} data-testid="invitation-row">
                  <div style={{ flex: 1 }}>
                    <div>
                      {i.kind === 'reviewer' ? 'Reviewer' : 'Participant'} link{i.label ? ` · ${i.label}` : ''}
                    </div>
                    <div className="as-label">
                      {i.uses} joined · made {formatClock(i.createdAt)}
                    </div>
                  </div>
                  {i.revokedAt ? (
                    <Pill tone="muted" ring>
                      Revoked
                    </Pill>
                  ) : expired ? (
                    <Pill tone="muted" ring>
                      Expired
                    </Pill>
                  ) : active ? (
                    <button className="as-btn as-btn--sm as-btn--danger" onClick={() => api.del(`/api/incidents/${incidentId}/invitations/${i.id}`).catch((e) => setErr(e.message))}>
                      Revoke
                    </button>
                  ) : (
                    <Pill tone="ok">Valid</Pill>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
