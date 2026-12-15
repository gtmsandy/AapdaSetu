# Security review

Scope: AapdaSetu backend (`backend/src/incident`), frontend (`frontend/src/aapda`), compose files, and the
deployment kit in `deploy/`. Method: reading the code paths below, plus the automated checks that exercise
them (backend unit tests, SentinelQA security oracles, blind mutation runs). This is a self-review, not an external audit.

## Who can do what

| Principal | How they prove it | Can | Cannot |
|---|---|---|---|
| Operator (incident owner) | `OWNER_ACCESS_KEY`, compared with `timingSafeEqual`; then an HMAC-signed, 12 h, httpOnly cookie | create incidents, enter any incident as owner | — |
| Commander / owner in an incident | per-incident session cookie `aapda_s_<incident>` | orders, alerts, zones (boundary / search area), roles, invites, close | act in another incident |
| Participant (guest) | invite link → session cookie for that one incident | messages, reports, map items, view requests, share location | orders, zones, roles, other incidents, anything after leaving or close |
| Reviewer | reviewer invite link | read the full record, replay, export | write anything |

## Controls, and where they live

- **One incident per session.** The session cookie name includes the incident id, and the session row is looked up by
  (incident, token hash) in `service.resolveSession`. HTTP routes and the socket handshake both go through it.
  Tested by `SQ-07` (crew's cookie against another incident → 401/403/404) and the `cross-incident` mutation.
- **Tokens.** Invite tokens and session tokens are 32 random bytes; only SHA-256 hashes are stored
  (`incident/tokens.ts`), so a database leak does not leak usable links or sessions. Invite tokens are returned once.
- **Cookies.** `httpOnly`, `SameSite=Strict`, `Secure` when `COOKIE_SECURE=true` (set by `deploy/docker-compose.prod.yml`).
- **CSRF / cross-origin.** Every non-GET request needs `x-aapda-csrf: 1` and, if an `Origin` header is present, an
  origin from `APP_ORIGINS` (`http-guards.originGuard`). The socket handshake checks the origin too.
- **Rate limits** (per IP, fixed window): owner login 10/min, join 30/min, join preview 60/min, messages 120/min,
  uploads 30/min, reports 60/min, media grants 120/min.
- **Leaving and closing revoke sessions** (`service.leave`, `service.close`); sockets of those sessions are cut.
  Tested by `SQ-07` and the `guest-after-close` mutation.
- **Message audience.** Visibility is computed in SQL (`msgVisibleSql`) and in code (`messageVisible`) from the
  recipient list fixed at send time. Tested by `SQ-05`, the explorer's invariant I1, and the `group-leak` mutation.
- **Role checks** for orders, zones and roles (`comms.ts`, `map.ts`, `service.setRole`). Tested by `SQ-05`, `SQ-08`,
  and the `priv-escalation` mutation.
- **Uploads.** Allow-list of image/video/audio types, size caps (images 10 MB, video 30 MB, voice 5 MB), and the
  first bytes are sniffed so a renamed file is refused. Files are served only to people who can see the item they
  belong to; voice notes only to people who can see the message.
- **Append-only record.** Postgres triggers reject UPDATE/DELETE on `incident_events` and `drone_samples`, reject
  any write to a closed incident's rows, and reject deleting incidents (`drizzle/0001`, `0002`, `0008`). This holds
  even against a bug in the application code.
- **Video access.** MediaMTX asks the backend (`/internal/media-auth`) before serving a stream; the backend grants
  a short-lived, per-drone token only to members of an incident with that drone attached.
- **Deliberate test bugs** (`backend/src/mutations.ts`, `frontend/src/aapda/mutations.ts`) are off unless
  `NODE_ENV` is not `production` *and* `AAPDA_MUTATIONS_ENABLED=1` *and* an id is chosen. The backend image sets
  `NODE_ENV=production`; `backend/tests/mutations.test.ts` proves every id is inert in production; the production
  frontend bundle is grepped for mutation code in CI (it contains none: checked locally on 2026-12-10).

## Findings from this review

| # | Finding | Status |
|---|---|---|
| 1 | The starter's simulator control API (`/api/control/*`: faults, drone commands), its `/dashboard`, and `/internal/media-auth` have no authentication. Fine on a laptop test bench; dangerous on the internet. | **Mitigated in the deployment kit:** `deploy/Caddyfile` returns 404 for those paths. Anyone deploying without the kit must block them. |
| 2 | Production compose published every service port on all interfaces. | `deploy/prod.env.example` binds backend, cockpit, WHEP, RTSP and MediaMTX API to `127.0.0.1`; only Caddy (80/443) and WebRTC media (8189) are public. |
| 3 | Small buttons on phones were under thumb size (34 px). Found by SentinelQA `SQ-01`. | Fixed (`theme.css`, 44 px on phones). Not a security issue; listed because the review and the test run happened together. |
| 4 | No Content-Security-Policy header. Cesium needs workers, blob URLs and third-party tile hosts, so a strict CSP needs careful testing. | **Open.** React escapes all user text; no `dangerouslySetInnerHTML` in `frontend/src/aapda`. |
| 5 | Owner access is one shared key, not per-person accounts. | **Accepted for this scope** (brief: no accounts for responders; the owner is the organisation). Rotate the key by changing `OWNER_ACCESS_KEY` and restarting the backend; existing operator cookies stop working because they are signed with the key. |
| 6 | Rate limits are in memory and per process. | Accepted for a single-instance deployment. A multi-instance deployment needs a shared store. |
| 7 | WebRTC media is not relayed through TURN. Phones behind strict carrier NAT may not get video. | **Open.** Telemetry, map, messages and orders do not depend on it. A self-hosted coturn is the free fix. |

## Not claimed

No penetration test, no dependency CVE audit beyond `npm audit` defaults, no load test beyond the localhost
long-run scenario (`SQ-12`).
