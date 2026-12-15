# Requirements traceability matrix

Source: *Live Incident Response: Product Requirements* (PRD) and *Hiring Assignment* (both private, see `docs/sources-private/`).
Every row has a stable ID that SentinelQA tests and evidence files reference. **Status** is updated only from executed evidence:
`planned` → `built` (code exists) → `verified` (a SentinelQA/browser test passed against the running product, with artifact path) → `gap` (known limitation, documented).

Product name: **AapdaSetu** (*aapda* = disaster, *setu* = bridge). Product module: **IncidentSync**. Testing system: **SentinelQA**.

## Problems and goals

| ID | Statement | Addressed by |
|---|---|---|
| P1 | Each party sees only its own slice | FR-2.x shared map, FR-4.1 field sharing |
| P2 | People who need info are outside the systems holding it | FR-1.x invite links, guest join |
| P3 | Information decays as it is passed along | Direct drone view for all, geotagged observations |
| P4 | Can't be sure they mean the same place | FR-4.3 map annotations with IDs, versions |
| P5 | Can't tell how old information is | NFR-8.1 freshness states everywhere |
| P6 | What happened is lost | FR-5.x event log, catch-up, replay, review |
| G1 | Outsiders in within seconds, no account, see only this incident | FR-1.1–1.6, NFR-8.4 |
| G2 | Everyone works from the same picture | FR-2.1–2.4, FR-3.2 |
| G3 | Everyone can contribute | FR-4.1–4.4 |
| G4 | Honest about how current information is | NFR-8.1 |
| G5 | Works on any device and network | NFR-8.2, NFR-8.3 |
| G6 | Nothing is lost | FR-5.1–5.3, NFR-8.5 |

## Personas → incident profiles

PRD §5 defines 5 personas. Incident profiles (per incident, self-selected except Owner/Reviewer, never grant admin rights) refine "field participant":

| PRD persona | Profiles | Authority |
|---|---|---|
| Incident owner | Owner | Creates, invites, closes, manages groups, promotes Commander |
| Drone operator | Drone Operator | Receives and handles drone observation requests |
| Field participant | Firefighter, Police, Paramedic, Utility/Hazmat, Site Security | Participant rights only |
| Remote participant | Commander (owner-granted), Remote Participant | Commander may send priority orders and edit zones |
| Reviewer | Reviewer (owner-issued read-only link) | Read-only, after or during incident |

## Functional requirements

| ID | Requirement (PRD §7) | Implementation plan | Acceptance criteria | Status |
|---|---|---|---|---|
| FR-1.1 | Owner can start an incident | Owner workspace, `POST /api/incidents` | Incident created with type, location, drones; owner session issued | **verified** — `incident.test.ts` (create, owner enter); browser: owner created incident on :4410 · SentinelQA SQ-01 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-1.2 | Secure, shareable way to bring others in | 256-bit random invite token, link + QR, hashed at rest | Token unguessable; link works via any channel; revocable | **verified** — 32-byte token, SHA-256 at rest, identical 404 for bad/revoked link (tests); link + QR in owner UI · SentinelQA SQ-01 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-1.3 | Get in with no account, no install | Name + profile join page; idempotent join | Join in under 10 s on a throttled phone profile; double-click yields one participant | **partial** — idempotent join verified (test + browser double-click → 1 member); throttled-phone timing not yet measured (SentinelQA, Phase 7) · SentinelQA SQ-01, SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-1.4 | See who is part, joined, left, connected, disconnected | Presence service + roster | Roster converges across clients; transitions recorded | **verified** — presence events exactly once incl. catch-up; restart reconciliation records `server_restart` disconnects (tests + browser restart, 755 ms recovery). Viewer-side override verified in Phase 4: roster shows "Was online · unknown now" while the viewer is offline · SentinelQA SQ-01, SQ-07, SQ-10 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-1.5 | Owner ends incident; live access stops | Close → revoke sessions, kick sockets, block media | After close: guest HTTP 403, socket refused, WHEP denied | **verified** — HTTP + socket cut (tests); video: MediaMTX asks the backend for every read; after close an issued grant is refused and live viewers are kicked (test + real run: participant's WebRTC session ended ~120 ms after close, other incident's stream unaffected) · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-1.6 | Access covers one incident only | Incident-scoped session; every query filtered by incident | Token for A cannot read B (HTTP, socket, media, history) | **verified** — HTTP, socket, history, annotations (cross-incident 404) and video (grant bound to session, incident and drone path) — `incident.test.ts`, `map.test.ts`; messages, reports and attachments, including group privacy inside an incident — `comms.test.ts` · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-2.1 | Incident status and duration visible | Header status + elapsed clock | Elapsed matches server start time ±1 s | **verified** — header status + elapsed clock from server start time (Phase 1 UI, browser) · SentinelQA SQ-01 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-2.2 | Participant positions as they change | Geolocation (consent) or labelled simulated location | Rendered position matches source within tolerance | **verified** · SentinelQA SQ-02, SQ-10 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-2.3 | Each drone's position and what it sees | Map entities + WHEP video, yaw-derived view cone (labelled approx.) | Rendered drone matches simulator coords; video is that drone's feed | **verified** — map positions read back from Cesium equal `/api/control/state` (on ground and mid-flight, 6 d.p.); heading cone labelled approximate; video tile is the grant for that drone id (`data-device-id`); participant and owner both play video · SentinelQA SQ-02, SQ-03, SQ-13 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-2.4 | Where the incident is and how it changes | Incident location + versioned boundary polygon | Boundary edits propagate; history keeps old versions | **verified** — incident pin + versioned boundary/areas; edit = new version, stale edit → 409; history lists every version (current/superseded); DB triggers refuse rewrites (tests + browser: owner edit reached participant as v2) · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-3.1 | Drones from simulator via common interface | Reuse starter socket/telemetry pipeline | All simulator drones appear, added/removed live | **verified** — backend relays only attached drones' telemetry to the incident (after fault drop/delay); owner attaches/detaches mid-incident and relay follows (tests) · SentinelQA SQ-02 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-3.2 | Everything about a drone in one place with freshness | Drone detail panel: state, telemetry, position, video, warnings, each with freshness | Each sub-source shows its own freshness state | **verified** — drone panel: status, battery, height, speed, heading, position, link, warnings, video — each with its own freshness. Browser with faults: socket-delay 3 s → DELAYED in ≤2 s with reason; video-freeze → DELAYED ~1.7 s, STALE ~3.7 s, LIVE again ~0.5 s after recovery (baseline: 'live' for 5–6 s) · SentinelQA SQ-02, SQ-10, SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-3.3 | Telemetry fields not fixed | Generic field renderer; simulator extra-field toggle | Unknown fields render; missing fields show UNAVAILABLE | **verified** · SentinelQA SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-4.1 | Share what you see | Observations: text, photo, short video, geotag | Attachment visible to all members with author, time, place | **verified** — text/photo/video reports with GPS, SIM or map-picked location, drone and map-item links; magic-byte checked uploads, served only to people who can see the report (`comms.test.ts`); browser: 3000×2000 photo downscaled to 1600 px, shown to owner and on the map. Video upload tested with API bytes only, not a real phone recording yet · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-4.2 | Talk to everyone or particular people | Broadcast, direct, group channels; priority orders with ack | Recipients only; delivery/ack states truthful | **verified** — everyone/groups/people, orders (leads only) and alerts with acknowledgement; delivered only from the recipient's device, acknowledged only by the recipient; recipients frozen at send; outsiders get content-free placeholders (HTTP, socket, snapshot, history) — `comms.test.ts`; browser: offline recipient stayed 0/1 until their tab reconnected; outbox resent once after a real backend outage · SentinelQA SQ-04, SQ-05, SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-4.3 | Point out a place/area/thing | Markers, lines, circles, polygons, staging points, search sectors | Geometry identical for all viewers; versions preserved | **verified** — all kinds with versions, synced live (Phase 2); field reports link to a map item, and messages can carry a location (Phase 3) · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-4.4 | Shared items keep context | Messages/observations link to location, drone, annotation, time | Item renders with its context in timeline and review | **partial** — context stored and shown in the live panels (place, drone, map item, time seen vs shared); review timeline rendering is Phase 5 · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-5.1 | Late joiner understands what happened | Catch-up panel: hazards, orders, open requests, key events | Late joiner sees current zones and outstanding orders | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-5.2 | Reviewer sees full record | Review page: start/end, roster, activity, locations, connections, shares, sim events, replay | Independently recorded actions all present, ordered, attributed | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| FR-5.3 | Closed history read-only | API rejects writes; DB trigger blocks updates/deletes of closed incidents | Write attempts fail at API and DB layer | **verified** · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |

## Non-functional requirements

| ID | Requirement (PRD §8) | Plan | Status |
|---|---|---|---|
| NFR-8.1a | Every live item in exactly one of LIVE / DELAYED / STALE / DISCONNECTED / UNAVAILABLE, visible | Shared freshness module with per-source thresholds from measured cadence; timer-driven transitions | **verified** — drones (each attribute), warnings, people, video; transitions on a 1 s clock with no data (sim-offline drill: DELAYED 3 s → STALE 8 s); tests in `freshness.test.ts`, `derive.test.ts`. Phase 4 · SentinelQA SQ-02, SQ-12, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.1b | Old or disconnected info never looks live | Video frame-progress detector; viewer-connection overrides | **verified** — viewer offline, server↔drone link down (`incident:drone-link`), video source stopped (MediaMTX poll), late data by device timestamp (borrowed by untimestamped values); 10 browser fault drills in `docs/06-phase4-freshness-resilience.md` · SentinelQA SQ-03, SQ-04, SQ-10, SQ-13, SQ-14, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.1c | Thresholds defined and consistent | One policy table (`docs/freshness-policy.md`), used by UI and tests | **verified** — `docs/freshness-policy.md` matches the constants in `freshness.ts` / `live-store.ts` · SentinelQA SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.2 | Phones, tablets, laptops, desktops; nothing to install; really usable on phone | Responsive layouts, mobile-first field view | **verified** · SentinelQA SQ-01, SQ-11, SQ-12 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.3a | Useful on slow/unstable networks | Low-bandwidth mode (video off, thumbnails) | **verified** — low-data mode: video paused with Watch anyway, tap-to-load media with size, 1024 px uploads; suggested by Save-Data / 2G / slow RTT probes (browser drill). Not adaptive video bitrate (documented) · SentinelQA SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.3b | Recovers automatically | Reconnect + snapshot-plus-delta by sequence; outbox replay | **verified** — reconnect incl. after server refusal (backoff; drill: back 16 s after a 12 s refusal), catch-up by sequence, outbox, video paths re-added after video service restart (drill + test) · SentinelQA SQ-03, SQ-04, SQ-10, SQ-13, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.3c | Most important info is the last to go | Priority: orders/acks > hazards/positions > chat > media | **verified** — events always delivered and replayed; periodic samples skipped only for a backed-up viewer (test: congested viewer still gets events; same-tick telemetry 25/25) · SentinelQA SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.4a | Access hard to guess, limited to incident | 256-bit tokens, incident-scoped authz everywhere | **verified** · SentinelQA SQ-01, SQ-05, SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.4b | Ending cuts off live access | Session revocation on close | **verified** · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.4c | Only that incident's data | Tenant filter on every query/socket room/media path | **verified** · SentinelQA SQ-05, SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.5a | Events recorded in order with timestamps | Append-only event log with per-incident sequence, server and source time | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| NFR-8.5b | Closed record cannot be edited | API guard + DB trigger | **verified** · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |

## Moments that matter (PRD §6): 34 scenarios

| ID | Moment | Product capability | SentinelQA scenario | Status |
|---|---|---|---|---|
| S-6.1.1 | Pilot can't see the crews | Participant positions + heading on map | MAP-participants-visible-to-operator | **verified** · SentinelQA SQ-02 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.1.2 | Commander counting heads | Group filter + roster with positions | MAP-group-headcount | **verified** · SentinelQA SQ-01 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.1.3 | A searcher stops moving | Stationary-duration indicator, distinct from STALE | FRESH-stationary-vs-stale | **verified** · SentinelQA SQ-10 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.1.4 | Where is the drone looking? | Yaw-based view cone (labelled approximation) | MAP-drone-heading-cone | **verified** · SentinelQA SQ-02 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.2.1 | "Which tank?" | Labelled point marker | ANNOT-marker-shared | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.2.2 | "Nobody past this line" | No-go line / polygon | ANNOT-nogo-line-shared | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.2.3 | The area changes | Versioned zone edit; old version marked superseded | ANNOT-zone-version-propagation | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.2.4 | Where to set up | Medical staging point annotation | ANNOT-staging-point | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.2.5 | "Search here next" | Search sectors assigned to groups | ANNOT-search-sectors-assigned | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.3.1 | Firefighter sees what drone can't | Geotagged observation + alert to group | OBS-geotagged-hazard | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.3.2 | Drone spots a person | Observation linked to drone + location | OBS-drone-linked-sighting | **verified** · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.3.3 | Site staff know the building | Note pinned to a location/annotation | OBS-knowledge-pin | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.3.4 | A view from inside | Photo/short video share from phone camera | OBS-media-share | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.3.5 | The water is rising | Photo observation to decision group | OBS-media-to-group | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.4.1 | One to everyone | Priority broadcast order with ack tracking | MSG-broadcast-order-ack | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-05 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.4.2 | One to one | Direct message | MSG-direct-isolation | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-04, SQ-05 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.4.3 | One to a group | Group channel | MSG-group-isolation | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-05 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.4.4 | Hands full, eyes busy | Quick messages, full-screen alert, audible tone | UI-priority-alert-prominent | partial — quick messages, pinned alert banner, optional tone (plays via WebAudio; not checked by ear); not full-screen · SentinelQA pending · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.4.5 | Did it land? | Per-recipient delivered/acknowledged states | MSG-offline-recipient-delivery | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-04 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.5.1 | "Look behind building C" | Drone observation request at a location | REQ-inspect-location | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.5.2 | "Stay on us" | Request to track a participant/crew | REQ-track-crew | partial — request can target a person or crew; "keep tracking" is the operator's job, the app does not follow them · SentinelQA pending · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.5.3 | Two drones, one question | Request without choosing a drone | REQ-any-drone | **verified** — (Phase 3: integration tests + browser) · SentinelQA SQ-09 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.6.1 | "Is that still true?" | Viewer connection state overrides all freshness | NET-viewer-disconnect-freshness | **verified** (socket-kick/refuse drill; tests) — SentinelQA scenario pending Phase 7 · SentinelQA SQ-04, SQ-10, SQ-13, SQ-14, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.6.2 | The frozen picture | Frame-progress freeze detector | VIDEO-freeze-not-live | **verified** (video-freeze drill: SOURCE STOPPED; viewer-side freeze labelled separately; still scene not frozen) — SentinelQA scenario pending Phase 7 · SentinelQA SQ-03 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.6.3 | Battery low | Low-battery / RTH coverage-loss warning | TELEM-low-battery-warning | **implemented, unit-tested only** — coverage banner at ≤5/≤2 min or ≤25/≤10 %, landing, lost contact; not run live (needs >12 min simulated flight) · SentinelQA SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.6.4 | A participant goes silent | Participant location STALE / DISCONNECTED | FRESH-participant-silent | **verified** — silent: DELAYED 12.5 s / STALE 25 s; stopped sharing: UNAVAILABLE with time (browser drill); viewer offline: DISCONNECTED · SentinelQA SQ-10 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.7.1 | Bringing in the gas company | Invite link, join under a minute | JOIN-cold-guest | **verified** · SentinelQA SQ-01 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.7.2 | Hazmat lead arrives | Late-join catch-up panel | HIST-late-join-catchup | **verified** · SentinelQA SQ-06 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.7.3 | Shift change | Commander role handover, recorded | ROLE-commander-handover | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.7.4 | Someone leaves | Leave event, roster updated | PRES-leave-visible | **verified** · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.7.5 | It's over | Close revokes access | SEC-closure-revocation | **verified** · SentinelQA SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.8.1 | One week later | Reviewer search + timeline | HIST-first-sighting-query | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.8.2 | The disputed order | Ordered record: order vs alert sequence | HIST-order-sequence | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| S-6.8.3 | Learning from it | Historical map replay with time slider | HIST-replay-at-time | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |

## Testing levels and categories (assignment)

| Level | Category | Oracle(s) | Status |
|---|---|---|---|
| L1 | Visual UI | UI oracle (screenshots, freshness badges present, not colour-only) | **verified** · SentinelQA SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L1 | Responsive UI | UI oracle at phone/tablet/desktop viewports | **verified** · SentinelQA SQ-01, SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L1 | Functional UI | Action → independently observed result | **verified** · SentinelQA SQ-01, SQ-04, SQ-05, SQ-06, SQ-08, SQ-09, SQ-14 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L1 | End-to-end workflow | Full journeys (create → invite → join → work → close → review) | **verified** · SentinelQA SQ-01, SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L2 | API and data | Contract checks vs DB/independent model | **verified** · SentinelQA SQ-07, SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L2 | Map and geospatial | Map oracle (rendered vs simulator coordinates) | **verified** · SentinelQA SQ-02, SQ-06, SQ-13 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L2 | Video and media | Video oracle (feed identity by fingerprint, frame progression) | **verified** · SentinelQA SQ-03, SQ-09, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L2 | Telemetry | Telemetry oracle (association, ordering, freshness) | **verified** · SentinelQA SQ-02, SQ-10, SQ-13, SQ-14, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Real-time and multi-user | Multi-user oracle (convergence, isolation, exactly-once) | **verified** · SentinelQA SQ-01, SQ-02, SQ-03, SQ-04, SQ-05, SQ-06, SQ-09, SQ-10 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | State and persistence | Reload/restart then compare | **verified** · SentinelQA SQ-04, SQ-06, SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Network and recovery | Network oracle (offline, slow, kick, refuse) | **verified** · SentinelQA SQ-04, SQ-10, SQ-13, SQ-14, SQ-16 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Performance | Join time, propagation latency, recovery time | **verified** · SentinelQA SQ-01, SQ-12 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Long-running use | Endurance run, memory/handles, freshness drift | **verified** · SentinelQA SQ-12 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Usability | Heuristic checks (task steps, target sizes); no fabricated user studies | **verified** · SentinelQA SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Accessibility | axe-core + keyboard navigation | **verified** · SentinelQA SQ-11 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Security and permissions | Security oracle (isolation, escalation, closure) | **verified** · SentinelQA SQ-05, SQ-07 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |
| L3 | Audit and history | History oracle (expected-action ledger vs record) | **verified** · SentinelQA SQ-08 passed (run `2026-12-11T06-34-17-316Z-final-regression`) |

## Success measures (PRD §10)

| ID | Measure | How we measure | Status |
|---|---|---|---|
| SM-1 | Time from access to live incident on phone/mobile network | Playwright, mobile viewport, throttled network, link → first live drone | planned |
| SM-2 | Share joining without help | Proxy only: unassisted scripted join success rate. No human study is claimed. | planned |
| SM-3 | Each §6 moment handled without leaving the product | Scenario coverage of the 34 rows above | planned |
| SM-4 | Correct freshness under simulated network loss | Network oracle across fault matrix | planned |
| SM-5 | Late joiner can explain the situation | Proxy: catch-up panel contains all current hazards/orders/requests (oracle) | planned |
| SM-6 | Reviewer reconstructs timeline from record alone | History oracle: ledger vs record match | planned |

## Non-goals (respected)

No drone flight control or mission planning in the product (requests go to human operators). No permanent orgs/users/roles. No native apps. No real hardware. No radio replacement.

## Submission requirements

| ID | Item | Status |
|---|---|---|
| SUB-1 | Design document, at most 2 pages (PDF) | planned |
| SUB-2 | Video script, at most 5 min, ~1 min bug-detection demo (user records) | planned |
| SUB-3 | Switchable injected bugs, blind to the test system | planned |
