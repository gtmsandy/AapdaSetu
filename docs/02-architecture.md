# Architecture

Status: **design**, written after the Phase 0 audit. Every decision below is checked against the starter code (see `00-repository-audit.md`).

## Shape: a modular monolith on the starter

```
                   ┌───────────────────────── one browser origin (:4410 here) ─────────────────────────┐
 Phone / laptop ──►│ reverse proxy (Vite dev proxy in dev, nginx in prod)                                │
                   │   /            → React app (landing, owner, join, workspace, review, legacy cockpit) │
                   │   /api, /socket.io → backend                                                         │
                   │   /media/*/whep → backend WHEP proxy (session-checked)                               │
                   └──────────────────────────────────────────────────────────────────────────────────────┘
backend (Express + socket.io, one process, modules):
  telemetry/  ← existing /sim namespace + publish() hook: stamp receivedAt, keep per-device state, sample history
  incident/   incidents, invitations, sessions, members, roles, closure
  presence/   socket presence, heartbeats, participant locations
  comms/      channels (broadcast, group, direct), messages, receipts, priority orders, acks
  geo/        annotations with versions (markers, lines, circles, polygons, staging, sectors)
  observe/    observations + attachments (private disk volume), drone observation requests
  events/     append-only incident event log with per-incident sequence → realtime fan-out + history
  review/     catch-up, timeline search, replay snapshots, report export
  mutations/  test-only bug switches (excluded from production, see below)
PostgreSQL 16 (Drizzle ORM, versioned SQL migrations)   ·   simulator (unchanged contract)   ·   MediaMTX (unchanged clips)
```

Why a monolith: one team, a 2-day window and a single real-time fan-out point. Separate services would add network hops and failure modes without benefit. Modules talk through function calls and the event log, not HTTP.

## Key decisions

| # | Decision | Why | Alternative rejected |
|---|---|---|---|
| D1 | Build inside the starter repo: extend `backend/`, `frontend/`, `protocol/` | Reuses the real simulator interface (FR-3.1), video and fault injection unchanged | Separate app: duplicates socket and video plumbing |
| D2 | **Single browser origin** via reverse proxy | HttpOnly `SameSite=Strict` session cookies without CORS credentials; CSRF reduced to same-origin + header check | Cross-origin API with bearer tokens in JS: exposed to XSS |
| D3 | PostgreSQL + Drizzle + numbered SQL migrations | Required by brief; transactions for sequence numbers; triggers for archive immutability | SQLite: no concurrent writers or triggers story for prod |
| D4 | **Per-incident event log** (`incident_events`, `seq` bigint assigned in the same transaction as the state change) | One ordering for realtime, reconnect catch-up (`since seq`), timeline, replay and audit | Separate audit table written after the fact: can diverge |
| D5 | Snapshot + delta recovery | On (re)connect the client sends `lastSeq`; the server replays missing events, or sends a fresh snapshot if the gap is too big. Client dedupes by `seq`. | Re-fetch everything: slow on weak networks |
| D6 | **Freshness computed per source** (telemetry attribute, position, video, warnings, each participant location) from receipt time, source time where present, expected cadence, and viewer connection state. A 1 Hz UI clock drives transitions so state changes even when no data arrives. | The baseline showed stale and delayed data looking live (audit §Fault experiments) | A single "socket connected" badge: proven insufficient |
| D7 | Video freshness from **decoded frame progress** (`getVideoPlaybackQuality().totalVideoFrames`, `requestVideoFrameCallback`) plus WebRTC `inbound-rtp` stats and the `video` topic | The baseline labelled a frozen stream `live` for about 5–6 s. Frame counters are the ground truth the viewer actually sees. | Trusting peer connection state: stays `connected` while frozen |
| D8 | **MediaMTX `authMethod: http`** → backend `/internal/media-auth` decides every read using the incident session | Protects video even if someone hits MediaMTX directly; closure revokes media immediately | Only hiding the URL: guessable path names `drone-1` |
| D9 | Telemetry is global (one simulator); incidents **attach drones**. History is sampled to 1 Hz per attached drone into `telemetry_samples` | FR-5.2 drone activity without storing every 2 Hz frame | Storing all frames: needless volume |
| D10 | Server-assigned `seq` and server `receivedAt` on every fan-out; client rejects regressions by source timestamp per attribute | Starter telemetry has no sequence numbers and only some timestamps | Trusting arrival order |
| D11 | Owner bootstrap: `OWNER_ACCESS_KEY` (operator secret from `.env`) unlocks the owner workspace. Guests join by name via invite link. | PRD: no permanent orgs/accounts; the operator already has Cockpit credentials in reality | Full user accounts: explicit non-goal |
| D12 | Roles are **incident-scoped**, server-authorized. Self-selected profile = label only. Owner grants Commander. | Prevents privilege escalation from a self-chosen label | Client-side role checks |
| D13 | Messages have per-recipient receipts: `sent` (server stored) → `delivered` (recipient client acked receipt) → `acknowledged` (human tapped). Client outbox keeps `pending` / `failed`. | "Did it land?" needs truth, not server acceptance | Marking delivered on server accept |
| D14 | Annotations are versioned rows; edits create a new version and supersede the old one (kept for history and replay) | "The area changes" moment; reviewer must see old boundary | In-place update |
| D15 | Closed incidents: API write guard **and** DB trigger rejecting INSERT/UPDATE/DELETE on incident-scoped tables once `closed_at` is set (except the reviewer-access audit) | FR-5.3 enforced below the app layer | App-only check |
| D16 | Control panel `/api/control/*` must not be reachable outside the test bench | Baseline lets anyone fly drones and inject faults | Leaving it open |

> **As built (D16):** the backend still serves the starter's control API without authentication (the simulator bench and SentinelQA rely on it). Production blocks `/api/control/*`, `/dashboard` and `/internal/*` at the HTTPS proxy (`deploy/Caddyfile`). See `docs/08-security-review.md` finding 1.

## Freshness policy (initial; finalised in `freshness-policy.md` from measured cadence)

Measured cadence at `SIM_SPEED=1`: position/attitude 2 Hz, heartbeat/battery/flight status/dock 1 Hz. Policy uses expected interval `T`:

| State | Rule (first match wins) |
|---|---|
| DISCONNECTED | Viewer socket not connected, **or** source reported disconnected (sim offline / device heartbeat lost / participant socket gone) |
| UNAVAILABLE | Source never existed, was removed, or the field was never reported |
| STALE | `now − lastReceived > max(5 s, 5T)` |
| DELAYED | Updates arriving, but `now − lastReceived > 2.5T`, **or** `receivedAt − sourceTime > 2 s` (when source time exists) |
| LIVE | Otherwise |

Video: LIVE needs frames advancing within the last 2 s; DELAYED when the frame rate is under 40 % of nominal (stutter); STALE when no new frame for 3 s while the stream is still announced; DISCONNECTED when the peer connection fails or the viewer is offline; UNAVAILABLE when video is disabled or absent.

Participant location: expected interval is the reporting interval (5 s, simulated or geolocation). **Stationary is not stale**: a participant who sends updates without moving stays LIVE with a "not moved for N min" note (S-6.1.3).

## Mutation isolation (blind testing)

- Mutations are named switches read only by app code (`backend/src/mutations/`, `frontend/src/mutations.ts`) from `AAPDA_MUTATIONS` (backend env) and the runtime config served to the browser in test mode only.
- Production: the backend refuses to start if `NODE_ENV=production` and any mutation is set; the frontend production build replaces the mutation module with a constant-false stub (Vite alias).
- **SentinelQA never reads the variable or imports mutation code.** A repository test greps `sentinelqa/` for `AAPDA_MUTATIONS` and mutation module paths and fails if found. A separate `scripts/mutate.sh <name>` restarts the stack with a mutation; the test runner is started separately and gets no hint.

## SentinelQA (outline; detailed in `05-testing-architecture.md`)

Requirements registry (IDs from `01-requirements-matrix.md`) → seeded scenario planner (model-based: state machine of incident actions with valid and invalid transitions) → actors (isolated Playwright browser contexts: owner, operator, firefighter, police, late joiner, outsider, reviewer) → running product → **independent oracles** (map, video, telemetry, multi-user, network, security, history, UI/accessibility) → evidence (screenshots, traces, sanitized network/simulator logs) → HTML + JSON reports.

Oracles compute expectations from **independent sources**: simulator `/api/control/state` for positions, sample-clip fingerprints for video identity, a test-side ledger of performed actions for history, and the other actors' screens for convergence. Never from the product's own state or code.
