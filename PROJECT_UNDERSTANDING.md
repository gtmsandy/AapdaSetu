# Project understanding — how AapdaSetu actually works

A plain explanation of what was built, for someone who has to explain it in their own words. Details and file paths are in `ARCHITECTURE.md`.

## The product in one paragraph

An incident owner (usually the drone operator) signs in with an operator key, starts an incident (its location is detected from the device) and gets one invite link. Anyone with the link opens it in a browser, types a name, picks what they are (firefighter, police, paramedic…), and is in: no account, no install. Everyone in the incident then works from one live page: a map with the drones, the people who share their position, hazards, no-go lines, staging points and responder units; each drone's telemetry and video with a freshness label on every value; chat to everyone, a group or particular people, with orders and alerts that must be acknowledged; field reports with photos; and requests to the drone team ("look behind building C"). Someone arriving late gets a catch-up summary. When the owner closes the incident, every guest is cut off (including video already playing), and the record becomes read-only for reviewers, who can search, replay and export it.

## Who can do what (server-enforced)

| Role | How you get it | Can |
|---|---|---|
| Owner | Starts the incident with the operator key | Everything; invite; make someone commander; close |
| Commander | Owner grants it (shift change) | Orders, boundaries, search areas, groups |
| Participant | Joins by link; the chosen profile is only a label | Messages, alerts, reports, map items, requests, share position |
| Reviewer | Reviewer link (works after close too) | Read and replay everything; change nothing |

A self-chosen profile ("Commander" typed as a name, or any profile) never grants authority: roles live on the server (`backend/src/incident/profiles.ts`).

## The five ideas that make it work

1. **One event log per incident.** Every change (join, message, map edit, acknowledgement, close…) is written together with an `incident_events` row that gets the next sequence number in the same database transaction. Live updates, reconnect catch-up, the activity log, the review timeline and the replay all read from this one ordering, so they cannot disagree.
2. **Truthful states.** A message is "accepted" when the server stores it, "delivered" only when the recipient's device says it has it, "acknowledged" only when the person presses the button. Nothing is marked done early.
3. **Freshness on every value.** Each telemetry attribute, each person's position and each video has its own state (LIVE, DELAYED, STALE, DISCONNECTED, UNAVAILABLE), recomputed every second even when nothing arrives, so silence turns into STALE on its own. Video freshness comes from frames actually decoded in the viewer's browser.
4. **Access is per incident and ends at close.** Invite links are 256-bit random tokens; only their hash is stored. A session cookie is bound to one incident. Closing revokes sessions, socket subscriptions and video grants, and database triggers refuse any change to a closed incident.
5. **Built for bad networks and phones.** Socket reconnect with catch-up by sequence number, client ids so retries never duplicate, periodic telemetry dropped before orders when a viewer's connection is backed up, a Low-data mode that stops video first, and a phone layout with tabs and large touch targets.

## Main files

| Area | Files |
|---|---|
| Incident lifecycle | `backend/src/incident/service.ts`, `router.ts`, `profiles.ts`, `tokens.ts` |
| Live relay, presence, catch-up | `backend/src/incident/socket.ts`, `events.ts` |
| Map | `backend/src/incident/map.ts`, `frontend/src/aapda/live/IncidentMap.tsx`, `MapWorkspace.tsx`, `units.ts` |
| Drones and freshness | `frontend/src/aapda/live/live-store.ts`, `derive.ts`, `freshness.ts`, `DronePanel.tsx`, `IncidentVideo.tsx` |
| Communication | `backend/src/incident/comms.ts`, `frontend/src/aapda/comms/*` |
| Video access | `backend/src/incident/media.ts`, `video/mediamtx.yml` |
| History and review | `backend/src/incident/drone-history.ts`, `frontend/src/aapda/pages/ReviewPage.tsx`, `live/replay.ts`, `components/CatchUp.tsx` |
| Database | `backend/src/db/schema.ts`, `backend/drizzle/*.sql` |
| Test-only bugs | `backend/src/mutations.ts`, `frontend/src/aapda/mutations.ts` |
| Testing system | `sentinelqa/src/*` (engine), `sentinelqa/harness/*` (mutation harness, one-off verifiers, PDF) |

## How the testing system decides what is correct

SentinelQA drives the real product in real browsers, one isolated browser context per person (so each has its own cookies and storage, like separate phones). It never asks the product what the right answer is. Instead:

| What is checked | Where the expected value comes from |
|---|---|
| Drone position on the map | The simulator's own state (`/api/control/state`), compared with the `data-lat/lon` the map item actually rendered, in metres |
| Telemetry values, new fields, battery | Values the test injects itself through the simulator control |
| Video identity and liveness | The fault the test switches on at the source (freeze one drone's stream only, so a correct screen for that drone cannot be LIVE), and the stream the browser actually requested after switching drones (network log) |
| Messages, receipts, privacy | Who the test sent to, and what each person's own screen and own session show |
| Shared map | The other people's screens (convergence of label and version) |
| History | A ledger of actions the test performed, in order, by whom, compared with the record |
| Security | HTTP status codes returned to the actor's own session when it tries something it must not do |

Each check records requirement id, expected, observed and pass/fail. A failure keeps screenshots and a Playwright trace. A test that cannot run (infrastructure) is reported as `infra`, never as a pass. The seeded explorer walks random but reproducible action sequences (seed saved) and checks four invariants; it is deterministic code, not an AI agent.

The mutation harness switches one realistic bug on in the isolated QA stack, runs the same engine without telling it, and only afterwards compares which runs failed. The engine has no code that reads the mutation flag (`sentinelqa/src/selfcheck.ts` proves it by scanning the engine).

## What it does not do

Fly drones (non-goal), record video, use real authentication beyond the operator key and invite links, or run an AI model at test time. See `KNOWN_LIMITATIONS.md`.
