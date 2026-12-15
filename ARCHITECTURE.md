# AapdaSetu (IncidentSync) — architecture as built

Verified against the code on branch `aapdasetu` (not the Phase-0 design in `docs/02-architecture.md`, which this supersedes where they differ). File paths are given so each statement can be checked.

## 1. Shape

A modular monolith built inside the FlytBase starter kit. The starter's simulator, video service, control panel and fault injection are kept and reused; the product is added to the starter's backend and frontend.

```
 phone / laptop browser ──► one origin (Vite in dev :4410, Caddy HTTPS in prod)
                             ├─ /               React app: landing, owner, join, incident workspace, review, legacy /cockpit
                             ├─ /api, /socket.io backend (Express + socket.io, one Node process)
                             └─ WHEP video       MediaMTX ──(authMethod: http)──► backend /internal/media-auth
 backend ─────► PostgreSQL 16 (Drizzle, 9 SQL migrations, immutability triggers)
   ▲  socket (shared secret)
 simulator (starter, + one test control)   video (MediaMTX + ffmpeg loop per drone, starter)
```

| Service (docker-compose.yml) | Role | Host port here (official) |
|---|---|---|
| `backend` | Express API, incident socket namespace, simulator relay, fault controller, media auth | 4400 (4000) |
| `frontend` | React 18 + Vite + Zustand + Cesium (dev server; nginx/Caddy in prod) | 4410 (4010) |
| `postgres` | PostgreSQL 16, all incident state and the event log | 5433 |
| `simulator` | Starter drone/dock simulator, publishes telemetry over socket.io | internal |
| `video` | MediaMTX: one looping clip per drone, WHEP for browsers | 8989 / 8289 |

Ports are shifted because another stack on this machine owns the official ones. The QA stack (`docker-compose.qa.yml`, project `aapda-qa`) uses 4500/4510/5533.

## 2. Backend modules (`backend/src`)

| Module | Responsibility |
|---|---|
| `incident/service.ts` | Incidents, invitations (256-bit token, only a SHA-256 hash stored), guest join (idempotent `joinKey`), sessions, roles (owner / commander / participant / reviewer), groups, close (revokes sessions) |
| `incident/events.ts` | Per-incident append-only event log `incident_events` with a `seq` assigned in the same transaction as the state change; one ordering for live fan-out, reconnect catch-up, history, replay and audit |
| `incident/socket.ts` | `/incident` socket namespace: authorises by session cookie, joins the incident room, replays missed events by `lastSeq` (or tells the client to resync), relays telemetry of attached drones stamped with server receive time, sends drone-link and video-source health, presence |
| `incident/map.ts` | Annotations (hazard, marker, staging, unit, line, circle, polygon, area, search area, boundary): GeoJSON validated per kind, every edit a new version (`annotation_versions`), stale edits rejected (`baseVersion`) |
| `incident/comms.ts` | Messages (everyone / groups / people), orders, alerts, voice notes, per-recipient receipts (delivered only when the recipient's device confirms; acknowledged only when the person presses Acknowledge), field reports with photo/video, drone view requests |
| `incident/media.ts` | Short-lived HMAC grants bound to session + incident + drone; MediaMTX asks `/internal/media-auth` before every read; `sweep()` ends sessions already watching when access is revoked |
| `incident/drone-history.ts` | Downsampled telemetry history (`drone_samples`: position every 2 s, battery and flight status on change or every 15 s) for review and replay |
| `control/*` | Starter control API and faults (socket-refuse/kick/delay/drop, sim-offline, video freeze/stutter/degrade/flicker), plus the test control `POST /api/control/telemetry` (battery level, extra telemetry fields) |
| `mutations.ts` | Test-only bug switches (see §6) |

Database (`backend/src/db/schema.ts`, migrations `backend/drizzle/0000–0008`): `incidents, incident_drones, members, invitations, sessions, groups, group_members, incident_events, annotations, annotation_versions, member_locations, messages, message_receipts, observations, attachments, view_requests, drone_samples` (17 tables). Triggers make the event log, message/observation rows and annotation history append-only, and freeze every incident-scoped table once `closed_at` is set (`0001_immutability.sql`, `0004_map_immutability.sql`, `0006_comms_rules.sql`).

HTTP API (all under `/api`, `backend/src/incident/router.ts`): `owner/login|me|logout|incidents`, `incidents` (create), `join/:token` (GET preview, POST join), and per incident `snapshot, events, invitations, leave, close, members/:id/role, groups, drones, annotations(+versions), locations, location/sharing, drone-track, messages(+ack), attachments, observations, requests(+action), media/:deviceId`. State-changing requests need the `x-aapda-csrf` header and an allowed origin; cookies are HttpOnly, SameSite=Strict.

Socket events (`protocol/src/index.ts`, `INCIDENT_SOCKET_EVENTS`): `incident:event, catch-up, resync, access-ended, telemetry, location, report-location, video-source, drone-link, ping`.

## 3. Data flow

1. **Telemetry.** Simulator → backend socket (`flytbase/{drone}/telemetry/{attribute}`, any attribute) → fault layer (drop/delay) → incident relay stamps `receivedAt` and fans out only to incidents the drone is attached to → browser `live-store` keeps the last valid value per attribute, rejects values older than the one shown (source timestamp), and `derive.ts` computes a freshness state per attribute on a 1 s clock.
2. **Actions** (join, message, annotation, report, request, role change, close). Browser → REST → service writes the row **and** an `incident_events` row in one transaction → event bus → socket fan-out to exactly the allowed audience → each browser applies the event by `seq` (duplicates ignored, gaps trigger catch-up or a fresh snapshot).
3. **Video.** Browser asks `/api/incidents/:id/media/:drone` for a grant → WHEP to MediaMTX with the grant → MediaMTX asks the backend → backend checks session, incident, membership, drone attachment. Video freshness is measured in the viewer from decoded-frame progress and WebRTC `inbound-rtp` bytes, not from connection state.
4. **Reconnect.** The client keeps `lastSeq`; on reconnect the server replays missed events once, or the client reloads the snapshot. Messages carry a client id, so retries never duplicate.

## 4. Freshness (NFR-8.1)

`frontend/src/aapda/live/freshness.ts` (one function used for drones, people and the map; video has its own frame-based rules in `IncidentVideo.tsx`). First match wins:

| State | Rule |
|---|---|
| DISCONNECTED | viewer not connected, or the source reports it is disconnected / server lost the simulator link |
| UNAVAILABLE | no value ever received (or source removed) |
| STALE | age > max(5 s, 5 × expected interval) |
| DELAYED | age > 2.5 × expected interval, or device-to-server lag > 2 s |
| LIVE | otherwise |

Participant positions use a 5 s interval; standing still while still reporting stays LIVE (S-6.1.3). Thresholds are documented in `docs/freshness-policy.md`.

## 5. Frontend (`frontend/src/aapda`)

Routes (`frontend/src/App.tsx`): `/` landing (paste an invite link), `/owner` (sign in, start incident with auto-detected location), `/join/:token` (name + role label, no account), `/i/:id` incident workspace, `/review/:id` read-only record and replay, `/cockpit` the original starter app.

Workspace: people column (invite link, my position, roster, groups), map (Cesium, shared annotations, responder units, drones, people), drone panel (all fields with per-field freshness, video), activity log, comms (messages with voice notes, field reports, drone requests), alert banner, coverage warnings, catch-up dialog. On phones the same page becomes five tabs (Chat, Map, Drones, People, Log) with 44 px touch targets; a Low-data switch stops video and photos while orders, positions and hazards keep flowing.

## 6. Test-only mutations

`backend/src/mutations.ts` (10) and `frontend/src/aapda/mutations.ts` (3). Active only if `NODE_ENV !== 'production'`, `AAPDA_MUTATIONS_ENABLED=1` and `AAPDA_MUTATION` names one; only `docker-compose.qa.yml` sets them, and only the harness sets the id. The production backend image sets `NODE_ENV=production`; the production frontend build drops the branches (`import.meta.env.DEV` is false). `backend/tests/mutations.test.ts` checks this.

## 7. SentinelQA (testing system, `sentinelqa/`)

```
requirements registry (registry.ts: 20 FR + NFR sub-items + 34 moments + 17 categories)
  → scenarios (scenarios.ts, 14) and seeded explorer (explorer.ts)
  → actors: isolated Playwright browser contexts (owner, crew on a phone, drone operator, late joiner, outsider, reviewer)
  → running product (QA stack, ports 4510/4500)
  → oracles independent of the product: simulator truth (/api/control/state), values the test itself injects,
    a ledger of actions the test performed, other actors' screens, decoded video frames, HTTP status of the actor's own session
  → evidence (per-check expected vs observed, screenshots, Playwright traces on failure, metrics)
  → runner (pass / fail / flaky / infra / inconclusive, one retry for infra only) → report.json + report.html
mutation harness (harness/mutate.ts) — separate process: switches one bug, runs the unchanged engine
  under an opaque label with all *MUTATION* env vars removed, maps label → bug only afterwards.
```

## 8. Production-style deployment

`deploy/docker-compose.prod.yml` + `deploy/Caddyfile`: HTTPS via Caddy, only 80/443 and the WebRTC UDP port public, `/api/control/*`, `/dashboard` and `/internal/*` blocked at the proxy, secure cookies, `NODE_ENV=production` (owner key ≥ 16 characters enforced). Runbook: `docs/09-deployment-runbook.md`. Not deployed publicly.
