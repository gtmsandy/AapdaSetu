# Final compliance audit: AapdaSetu (IncidentSync)

**Audit date:** 2026-12-11. **Branch:** `aapdasetu`.

**Sources checked against:**
- the private PRD and the assignment brief (`docs/sources-private/`, git-ignored, not reproduced here);
- the code on this branch;
- real runs of the product.

The recruitment email and the job description were not available, so they are not audited.

**Status meanings:**

| Status | Meaning |
|---|---|
| VERIFIED | A real run of the running product (browser and/or the actor's own HTTP session) produced the evidence cited, and it passed. |
| PARTIAL | Implemented, but only part of the requirement has run-time evidence, or the evidence is indirect. The reason is given. |
| FAILED | A run showed it does not work. |
| MISSING | Not implemented. |
| UNVERIFIED | Implemented or claimed, but there is no run-time evidence, for example because it needs human participants. |
| BLOCKED | Could not be tested in this environment. |
| NOT APPLICABLE | A non-goal or out of scope. |

**Evidence sources:**

| Ref | Run | Artifact |
|---|---|---|
| **R1** | Regression baseline, mutations off: 14/14 scenarios, 94/94 checks (before the audit fixes) | `sentinelqa/artifacts/2026-12-10T21-38-45-173Z-baseline-v2/` |
| **RF** | **Final regression after all audit fixes**, mutations off: **15/15 scenarios, 103/103 checks**, 0 flaky / infra / inconclusive; coverage requirements 32/32, categories 17/17, moments 34/34; 5 min 17 s | `sentinelqa/artifacts/2026-12-11T06-34-17-316Z-final-regression/` |
| **R2** | Demo suite, healthy: 2/2, 11/11 checks, 46 s | `artifacts/2026-12-10T23-20-24-266Z-demo-healthy-final/` |
| **R3** | Production-style stack smoke run, through Caddy HTTPS with `NODE_ENV=production` | `artifacts/*-prodcheck-smoke-2/` |
| **R4** | Slow-4G phone join (SQ-15) on the production build | `artifacts/*-prodcheck-perf*` |
| **R5** | Blind mutation run 2 (final): **12 of 13 detected** (`missing-reconnect` survived); baseline 14/14, 98/98; 0 flaky / infra in 14 runs. Run 1: 11/13 | `sentinelqa/artifacts/mutation-2026-12-11T06-39-39-771Z/`, `MUTATION_RESULTS.md` |
| **U** | Backend integration tests (real PostgreSQL and sockets, 89/89) and frontend unit tests (59/59) | — |

U is supporting evidence only. The brief says unit and source tests alone do not count, so no row is VERIFIED on U alone.

Every check in RF (the final run) is listed with its expected and observed values in the appendix at the end. The appendix was generated from `report.json` by `sentinelqa/harness/evidence-appendix.ts`, not typed by hand.

---

## 1. Summary counts

| Group | Total | VERIFIED | PARTIAL | UNVERIFIED | FAILED / MISSING | N/A |
|---|---|---|---|---|---|---|
| Functional requirements (FR-1.1 … FR-5.3) | 20 | 20 | 0 | 0 | 0 | 0 |
| Non-functional sub-items (NFR-8.1a … 8.5b) | 12 | 12 | 0 | 0 | 0 | 0 |
| Freshness states (§8.1) | 5 | 5 | 0 | 0 | 0 | 0 |
| §6 operational moments | 34 | 32 | 2 | 0 | 0 | 0 |
| Problems P1–P6 / Goals G1–G6 | 12 | 12 | 0 | 0 | 0 | 0 |
| Personas | 5 | 5 | 0 | 0 | 0 | 0 |
| Success measures (§10) | 6 | 3 | 1 | 2 | 0 | 0 |
| Testing levels / categories | 3 / 17 | 3 / 17 | 0 | 0 | 0 | 0 |
| Assignment deliverables and constraints | see §9 | | | | | |

Counts reflect the final run RF (§11). Rows changed by the final audit fixes are marked **(audit fix)**.

---

## 2. Functional requirements (PRD §7)

Matrix columns:
- **Implementation:** the main file.
- **Test executed:** the scenario.
- **Observed:** the value from R1 unless stated otherwise.

The **Expected** column is the oracle, which never comes from the product itself. Observed values are quoted from R1; every one of these checks passed again in the final run RF (appendix).

| ID | Requirement | Implementation | Actual behaviour | Test executed | Expected | Observed | Evidence | Status | Required fix |
|---|---|---|---|---|---|---|---|---|---|
| FR-1.1 | Owner can start an incident | `backend/src/incident/service.ts` `createIncident`; `frontend/src/aapda/pages/OwnerPage.tsx` | Owner signs in with the operator key and fills title/type. Location is detected from the device or the map. Drones are attached. Lands in the workspace. | SQ-01 (incident created through the **UI**) **(audit fix: explicit check)** | Incident page opens, status `active`, role owner | page open, active, owner | audit-new-checks run + mutation-run baseline | VERIFIED | — |
| FR-1.2 | Secure, shareable way to bring others in | `service.ts` `createInvitation`, `tokens.ts` | One link per incident, 256-bit random token, only the SHA-256 hash stored, can be revoked | SQ-01 (two people join from the link; explicit check **(audit fix)**), guessed link | Token ≥ 43 base64url chars; 2 of 2 joiners inside; guessed token 404 | 43 chars, 2 of 2; 404 | R1 + audit-new-checks | VERIFIED | — |
| FR-1.3 | No account, no install | `pages/JoinPage.tsx` | Name and a role label only, in the browser | SQ-11 | ≤ 1 typed field | 1 | RF | VERIFIED | — |
| FR-1.4 | See who is part, joined, left, connected, disconnected | `components/Roster.tsx`, `incident/socket.ts` presence | Roster shows online/offline/left per person. Join is idempotent (`joinKey`). | SQ-01, SQ-07, SQ-10 | 3 online, no duplicate on retry, left marked, silent → offline | 2 ms; 1 copy; 18 ms; 257 ms | RF | VERIFIED | — |
| FR-1.5 | Owner ends incident; live access stops | `service.ts` `close`, `media.ts` `sweep` | Sessions revoked, sockets told `access-ended`, video grants refused | SQ-07 | Guest screen shows closed; guest API 401 | 253 ms; 401 | RF | VERIFIED | — |
| FR-1.6 | Access covers one incident only | session bound to `incidentId` (`service.ts` `principal`) | Another incident's API and page refuse | SQ-07 | 401/403/404, page empty | 401, 401, not shown | RF | VERIFIED | — |
| FR-2.1 | Status and duration visible | `IncidentPage.tsx` header | Title, status and running clock | SQ-01 | Title + clock | "00:01" | RF | VERIFIED | — |
| FR-2.2 | Participant positions as they change | `MyPosition`, `socket.ts` `report-location`, `IncidentMap.tsx` | Shared positions on everyone's map, with freshness | SQ-02, SQ-10 | Crew on pilot's map, LIVE; standing still stays LIVE | 265 ms; LIVE | RF | VERIFIED | — |
| FR-2.3 | Each drone's position and what it sees | `IncidentMap.tsx`, `IncidentVideo.tsx`, `media.ts` | Drone entity at its telemetry position, view cone by heading, live video per drone | SQ-02, SQ-03, SQ-13 | Rendered position within 30 m of simulator truth; heading ±10°; correct video stream requested | 0 m × 6; 47°/47°; LIVE 2045 ms; the stream request matches | R1, RF, R2 | VERIFIED | — |
| FR-2.4 | Where the incident is and how it changes | `incident/map.ts`, `MapWorkspace.tsx` | Incident location, boundaries and areas are versioned, and edits are live for everyone | SQ-06 | Edit on another screen without reload | 74 ms | RF | VERIFIED | — |
| FR-3.1 | Drones from the simulator via the common interface | starter socket relay in `incident/socket.ts` | Telemetry relayed only to incidents the drone is attached to | SQ-02 | drone-1 on operator's map | present | RF | VERIFIED | — |
| FR-3.2 | Everything about a drone in one place, with freshness | `live/DronePanel.tsx` | Status, battery, height, speed, heading, position, link, warnings, all raw fields, video; a freshness pill on each | SQ-02, SQ-14 | Battery = simulator ±2; low battery warns; healthy clears | 96% vs 95.5%; warn 1292 ms; cleared 757 ms | RF | VERIFIED | — |
| FR-3.3 | Telemetry fields not fixed | `live-store.ts` (any attribute), `DronePanel` "All telemetry fields"; simulator test control | Unknown attributes are shown and kept live | SQ-14 (injects `gas_sensor.ch4_ppm`) | Value shown and follows changes | 215 → 252 shown, 1032 ms | RF | VERIFIED | — |
| FR-4.1 | Share what you see | `comms/ObservationComposer`, `incident/comms.ts` | Photo/video field reports with place, drone or map item | SQ-09 | Report with photo reaches commander; photo opens | 1 attachment; 200 image/png | R1, RF | VERIFIED (photo; video attachment not exercised in a browser) | — |
| FR-4.2 | Talk to everyone or particular people | `comms.ts`, `comms/*` | Everyone / groups / people; orders, alerts, voice notes; true receipts | SQ-04, SQ-05, SQ-09 | DM, group and alert reach exactly the audience; accepted → delivered → acknowledged | as listed in appendix | RF | VERIFIED | — |
| FR-4.3 | Point out a place, area or thing | `incident/map.ts` (10 kinds), `MapWorkspace.tsx` | Hazard, boundary, line, staging, search area, etc., on everyone's map | SQ-06 | 5 kinds appear on another map; placed < 2 m; stale edit 409; versions kept | 273–285 ms; 0.0 m; 409; 2 | RF | VERIFIED | — |
| FR-4.4 | Shared items keep context | `comms.ts` observation links | Reports keep drone, map item, place and audience | SQ-09 | All four kept | drone, annotation, location, group | RF | VERIFIED | — |
| FR-5.1 | Late joiner understands what happened | `components/CatchUp.tsx` | Catch-up opens on entry: hazards, orders, people, drones, recent events; reopenable from the top bar | SQ-06 | Opens by itself; lists the hazard | shown; contains label | R1, RF | VERIFIED (machine check; human comprehension: see §7 measure 5) | — |
| FR-5.2 | Reviewer sees the full record | `pages/ReviewPage.tsx`, `live/replay.ts` | Read-only timeline, search, replay slider, JSON export | SQ-08 | Search finds order; export downloads; slider start/end correct | 1 match; JSON file; start/end within bounds | RF | VERIFIED | — |
| FR-5.3 | Closed history read-only | DB triggers `0001`, `0004`, `0006`; `service.ts` | Reviewer reads after close; all writes refused | SQ-07 | 200 + events after close; new message refused | 200, 30 events; 401 | R1, RF (+U triggers) | VERIFIED | — |

## 3. Non-functional requirements (PRD §8)

| ID | Requirement | Implementation | Test | Expected | Observed | Evidence | Status | Fix |
|---|---|---|---|---|---|---|---|---|
| NFR-8.1a | Every live item in exactly one visible freshness state | `live/freshness.ts`, `FreshPill` | SQ-02, SQ-12, SQ-16 **(audit fix)** | One state per item; LIVE while flowing | LIVE; LIVE after 2 min | R1 + final run | VERIFIED | — |
| NFR-8.1b | Old or disconnected info never looks live | `freshness.ts`, `IncidentVideo.tsx` (decoded frames) | SQ-03, SQ-04, SQ-10, SQ-13 | Frozen video, lost link, simulator offline, silent person: none stays LIVE; no jump back | 1573 ms; 7 ms; 11 ms; 10 ms; no jump back in 169 samples | RF | VERIFIED | — |
| NFR-8.1c | Thresholds defined and consistent | `docs/freshness-policy.md`, one function for all | SQ-14 | Panel and map agree during an outage | 0 lasting disagreements | RF | VERIFIED | — |
| NFR-8.2 | Phones to desktops; nothing to install | responsive layout, 5 phone tabs, 44 px targets | SQ-01, SQ-11, SQ-12 | No overflow; ≥ 36 px targets; axe 0 serious/critical on 3 pages; keyboard reach; no heap growth | 0 px; 44 px; 0/0/0; reached; 0.0 MB | R1, RF | VERIFIED (Chromium only, see L-T4) | — |
| NFR-8.3a | Useful on slow/unstable networks | Low-data mode, lazy Cesium, route splitting | SQ-11, SQ-15 (Slow-4G + 4× CPU, production build) | Video held in low data; link → live ≤ 10 s | offered; 2.6–3.0 s (was 12.2 s before the fix) | R1, RF, R4 | VERIFIED (emulated network) | fixed in `3a1536d` |
| NFR-8.3b | Recovers automatically | socket reconnect + `lastSeq` catch-up, client ids | SQ-03, SQ-04, SQ-10 | Video, connection and drone return to LIVE; queued order arrives without reload | 6412 ms; 227 ms; 1022 ms; 13186 ms | RF | VERIFIED | — |
| NFR-8.3c | Most important info is the last to go | Server drops periodic telemetry before events; Low-data mode | SQ-14 | Low data: 0 video requests, alert and hazard still arrive | 0 requests; alert 4 ms; hazard shown | RF | VERIFIED | — |
| NFR-8.4a | Access hard to guess, limited to incident | 256-bit tokens, server roles | SQ-01, SQ-05, SQ-08 | Guessed link 404; participant cannot order or self-promote; reviewer read-only | 404; 403; 403; 403 | R1, RF (+U hashing, CSRF, cookie flags) | VERIFIED | — |
| NFR-8.4b | Ending cuts off live access | `close` revokes sessions and grants | SQ-07 | Leaver and guest after close get 401/403 | 401; 401 | R1, RF (+U video grant revocation) | VERIFIED | — |
| NFR-8.4c | Only that incident's data | audience filter in `comms.ts`, per-incident rooms | SQ-05, SQ-09, SQ-07 | DM, group message and group report hidden from non-members | hidden (screen and API) | RF | VERIFIED | — |
| NFR-8.5a | Events in order with timestamps | `incident/events.ts` (`seq` in the same transaction) | SQ-08 | Strictly increasing; order matches the test's own action ledger | 0 < 1 < 20 < 22 < 23 | RF | VERIFIED | — |
| NFR-8.5b | Closed record cannot be edited | DB triggers | SQ-07 | New message after close refused | 401 | R1, RF (+U triggers refuse UPDATE/DELETE) | VERIFIED | — |

## 4. Freshness states (PRD §8.1)

| State | Rule (`freshness.ts`) | Browser evidence | Status |
|---|---|---|---|
| LIVE | otherwise | SQ-02 battery LIVE, SQ-10 still person LIVE, SQ-12 LIVE after 2 min | VERIFIED |
| DELAYED | age > 2.5 × interval or source lag > 2 s | SQ-16: `socket-delay` 3000 ms → battery DELAYED after 2569 ms, back to LIVE 1036 ms after clearing **(audit fix)** | VERIFIED |
| STALE | age > max(5 s, 5 × interval) | SQ-16: `socket-drop` 100 % on a working link → STALE after 7917 ms (sequence LIVE → DELAYED → STALE), LIVE again in 257 ms **(audit fix)** | VERIFIED |
| DISCONNECTED | viewer or source disconnected | SQ-03 video, SQ-10 drone and person, SQ-14 | VERIFIED |
| UNAVAILABLE | never received | SQ-16: crew on Low data, 0 media requests → video UNAVAILABLE **(audit fix)** | VERIFIED |

## 5. Operational moments (PRD §6)

All 34 ran in R1 (see the appendix map at the end). This table judges whether the check really demonstrates the moment, not just whether it is tagged.

| Moment | How the product handles it | Check that demonstrates it | Status |
|---|---|---|---|
| 6.1.1 Pilot can't see the crews | Crews share position; shown on pilot's map | SQ-02: crew on pilot's map, LIVE | VERIFIED |
| 6.1.2 Commander counting heads | Roster with online count | SQ-01: 3 online, no duplicates | VERIFIED |
| 6.1.3 A searcher stops moving | Still-but-reporting stays LIVE, with "not moved for" hint | SQ-10: still crew LIVE | VERIFIED (the hint after 60 s is not checked) |
| 6.1.4 Where is the drone looking? | Heading and view cone | SQ-02: heading matches simulator | VERIFIED (cone drawn from the same heading; not pixel-checked) |
| 6.2.1 "Which tank?" | Hazard marker on everyone's map | SQ-06 | VERIFIED |
| 6.2.2 "Nobody past this line" | Boundary/line | SQ-06 | VERIFIED |
| 6.2.3 The area changes | Versioned edits, stale edit refused | SQ-06: 409, 2 versions | VERIFIED |
| 6.2.4 Where to set up | Staging point | SQ-06 | VERIFIED |
| 6.2.5 "Search here next" | Search area for a group | SQ-06 | VERIFIED |
| 6.3.1 Firefighter sees what the drone can't | Photo report | SQ-09 | VERIFIED |
| 6.3.2 Drone spots a person | Report tied to the drone and place | SQ-09 FR-4.4 (posted by the operator's session, read by the commander) | VERIFIED |
| 6.3.3 Site staff know the building | Report tied to a map item | SQ-09 FR-4.4 | VERIFIED |
| 6.3.4 A view from inside | Photo report from a phone | SQ-09 | VERIFIED |
| 6.3.5 The water is rising | Located report to a group | SQ-09 FR-4.4 + NFR-8.4c | VERIFIED |
| 6.4.1 One to everyone | Message/alert to all | SQ-05 alert banner on both crews | VERIFIED |
| 6.4.2 One to one | Direct message | SQ-04, SQ-05 | VERIFIED |
| 6.4.3 One to a group | Group message | SQ-05 | VERIFIED |
| 6.4.4 Hands full, eyes busy | Voice note, quick messages, alert banner + tone | SQ-09 voice note arrives | VERIFIED (sound not verified by ear, L6) |
| 6.4.5 Did it land? | Accepted → delivered → acknowledged | SQ-04 | VERIFIED |
| 6.5.1 "Look behind building C" | Drone view request to pilots | SQ-09: shown on pilot screen | VERIFIED |
| 6.5.2 "Stay on us" | Follow-a-person request | SQ-09: request accepted (201); **pilot screen not checked** | PARTIAL |
| 6.5.3 Two drones, one question | Request without a chosen drone, left for any pilot | SQ-09: accepted, no drone; **second pilot screen not checked** | PARTIAL |
| 6.6.1 "Is that still true?" | Freshness on everything | SQ-04, SQ-10, SQ-13, SQ-14 | VERIFIED |
| 6.6.2 The frozen picture | Frame-based video freshness | SQ-03 | VERIFIED |
| 6.6.3 Battery low | Coverage warning | SQ-14 (18 % → warning, 100 % → cleared) | VERIFIED |
| 6.6.4 A participant goes silent | Position goes non-LIVE, roster offline | SQ-10 | VERIFIED |
| 6.7.1 Bringing in the gas company | Invite link, name-only join | SQ-01 | VERIFIED |
| 6.7.2 Hazmat lead arrives | Catch-up for a late joiner | SQ-06 | VERIFIED |
| 6.7.3 Shift change | Owner makes someone commander | SQ-08 | VERIFIED |
| 6.7.4 Someone leaves | Leave revokes access, roster shows left | SQ-07 | VERIFIED |
| 6.7.5 It's over | Close cuts everyone off | SQ-07 | VERIFIED |
| 6.8.1 One week later | Reviewer link works after close | SQ-07, SQ-08 | VERIFIED |
| 6.8.2 The disputed order | Who sent, who acknowledged, when | SQ-08 vs ledger | VERIFIED |
| 6.8.3 Learning from it | Search, replay, export | SQ-08 | VERIFIED |

**PARTIAL items (P2, not fixed):** for 6.5.2 and 6.5.3 the product shows the request in every pilot's Requests tab. That was checked for 6.5.1, which uses the same component. The only gap is that the scenario does not look at a second pilot's screen for these two variants.

## 6. Problems, goals and personas (PRD §3–§5)

| ID | Statement (short) | How addressed | Evidence | Status |
|---|---|---|---|---|
| P1 / G2 | Each party sees only its own slice / one shared picture | One workspace: map, drones, people, comms for all | SQ-02, SQ-06, SQ-05 (convergence across screens) | VERIFIED |
| P2 / G1 | Outsiders are outside the systems / bring them in, no account | Invite link, name-only join, one incident only | SQ-01, SQ-07, SQ-15 | VERIFIED |
| P3 / G3 | Information decays / everyone contributes | Reports with photo, voice, location; requests to drone team | SQ-09 | VERIFIED |
| P4 | Can't be sure we mean the same place | Shared map items, reports tied to map items | SQ-06, SQ-09 | VERIFIED |
| P5 / G4 | Can't tell how old info is / honest freshness | Freshness on every value, frame-based video | SQ-03, SQ-10, SQ-13, SQ-14, SQ-16 | VERIFIED |
| P6 / G6 | What happened is lost / late join and review | Event log, catch-up, review, replay, export | SQ-06, SQ-08 | VERIFIED |
| G5 | Works on any device and network | Phone layout, low data, lazy loading, reconnect | SQ-01, SQ-11, SQ-15, SQ-04 | VERIFIED (Chromium, emulated network) |
| Persona: Incident owner | Start, bring people in, know who's there, close | Owner pages, roster, close | SQ-01, SQ-07 | VERIFIED |
| Persona: Drone operator | Know what ground needs and where people are | Requests tab, people on map | SQ-02, SQ-09 | VERIFIED |
| Persona: Field participant (phone, poor network) | Essentials at a glance, send what they see | Phone tabs, voice, photo, low data | SQ-01, SQ-09, SQ-11, SQ-15 (phone actor) | VERIFIED |
| Persona: Remote participant (laptop) | Whole picture, steer | Desktop layout, orders, groups | SQ-04, SQ-05, SQ-11 | VERIFIED |
| Persona: Reviewer | Reconstruct what happened | Review page | SQ-08 | VERIFIED |

## 7. Success measures (PRD §10)

| Measure | Result | Status |
|---|---|---|
| 1. Time from receiving access to the live incident, phone, mobile network | Production build, Chrome DevTools Slow-4G-like throttling (150 ms, 1.6/0.75 Mbps) + 4× CPU, phone viewport. Link → live incident 2611–2968 ms over 4 runs (target ≤ 10 s); 12204 ms before the lazy-loading fix. | VERIFIED under emulation (no real phone or real network, T5) |
| 2. Share of participants who get in without help | No human study. Automated proxy: join needs one typed field (SQ-11); every scripted joiner gets in. | UNVERIFIED |
| 3. Each §6 moment handled without leaving the product | 32 of 34 demonstrated in one product; 2 partially (§5) | PARTIAL |
| 4. Every piece of live information shows the correct freshness state under simulated network loss | sim-offline, socket drop/delay, video freeze, phone offline: SQ-03, SQ-04, SQ-10, SQ-14, SQ-16 | VERIFIED |
| 5. A late joiner can explain the situation without being briefed | No human study. Automated proxy: catch-up opens on entry and lists current hazards (SQ-06). | UNVERIFIED |
| 6. A reviewer can reconstruct the timeline from the record alone | SQ-08 compares the record with the test's own ledger: order, actor, acknowledger | VERIFIED |

## 8. Testing system (assignment Part 2)

| Requirement from the brief | Implementation | Evidence | Status |
|---|---|---|---|
| Tests the running product from the user's point of view | Playwright, one isolated browser context per person, the real UI | RF | VERIFIED |
| Reproducible evidence | report.json/html, per-check expected/observed, screenshots and traces on failure, seeded explorer with saved plans | RF, explorer run | VERIFIED |
| Based on requirements | `registry.ts`: 20 FR, 12 NFR sub-items, 34 moments, 17 categories; coverage computed from what ran | RF coverage line | VERIFIED |
| Level 1 (visual, responsive, functional, E2E) | SQ-01, SQ-11 (layout ratios, axe, keyboard) | R1, RF | VERIFIED (no pixel snapshot testing, T2) |
| Level 2 (API/data, map, video, telemetry) | SQ-02, SQ-03, SQ-13, SQ-14, SQ-07, SQ-08 | RF | VERIFIED |
| Level 3 (real-time, state, network, performance, long-run, usability, a11y, security, audit) | SQ-04 … SQ-15 | R1, RF, R4 | VERIFIED (long-run is 2 min, T7; usability is automated heuristics, not people) |
| Realistic injected bugs, switchable | 13 mutations (10 backend, 3 frontend), `harness/switch.sh` | `MUTATION_RESULTS.md` | VERIFIED (12/13 caught blind; 1 survivor explained) |
| Not told which bug is active | Harness strips `*MUTATION*` env; opaque labels; `selfcheck` scans the engine | `npm run selfcheck` | VERIFIED |
| Healthy when no bug is on | Baseline run inside the mutation run | R5 | VERIFIED (14/14, 98/98) |
| Environment faults count as scenarios | sim-offline, socket-drop/delay, video-freeze, phone offline | SQ-03, SQ-04, SQ-10, SQ-14, SQ-16 | VERIFIED |
| Mutations disabled in production | `NODE_ENV=production` guard, flag only in `docker-compose.qa.yml`; production bundle has 0 mutation strings | R3 + U `mutations.test.ts` | VERIFIED |

## 9. Assignment, constraints and submission

| Item | Status | Note |
|---|---|---|
| Built on the starter kit (simulator, video, control panel reused) | VERIFIED | `ARCHITECTURE.md` §1 |
| FR-3.3: change simulator fields to check coping | VERIFIED | Simulator test control + SQ-14 |
| Simplifications recorded in the design doc | VERIFIED | `KNOWN_LIMITATIONS.md`, design PDF |
| Non-goals respected (no flight control, no native apps, no accounts or org management, no real hardware) | NOT APPLICABLE (respected) | — |
| Assumptions (§9): simulated drones, variable fields, modern browser, channel-agnostic access | VERIFIED | Link is plain text; any channel works |
| No paid APIs, no Supabase, no cloud | VERIFIED | Local Docker only |
| Design document ≤ 2 pages PDF | VERIFIED (2 A4 pages, built by `sentinelqa/harness/build-pdf.ts`, which fails above 2) | `docs/AapdaSetu-design.pdf` |
| Video ≤ 5 min, own voice | Script prepared (`docs/video-script.md`); **recording is the user's** | not recorded by Claude |
| Submission | **Not submitted** (the user does this) | — |
| Public deployment | **Not done** (optional; needs approval and a free host) | Production-style startup verified locally (R3) |
| CI | Workflow written, **never run** (T9) | — |

## 10. Gaps found in this audit, ranked

| # | Gap | Priority | Action |
|---|---|---|---|
| 1 | Phone late joiner could not see or dismiss the catch-up dialog (rendered inside a hidden column, under the tab bar) | P0 (real user defect, found by SentinelQA) | Fixed `f25d641` (portal + z-index); SQ-06 passes |
| 2 | Phone on Slow-4G took 12.2 s from link to live incident (> 10 s target) | P1 (success measure 1) | Fixed `3a1536d` (Cesium loaded only when a map is shown, route splitting). 2.6–3.0 s |
| 3 | FR-3.3 had no run-time proof (simulator fields were fixed) | P1 | Simulator test control + SQ-14 |
| 4 | Battery-low (6.6.3), NFR-8.1c consistency, NFR-8.3c priority had no checks | P1 | SQ-14 |
| 5 | SQ-08 replay oracle was wrong for a live incident (flaky) | P1 (test correctness) | Oracle corrected; app slider max rounding fixed `ae8206c` |
| 6 | SQ-05/09 group checks read the wrong response field; SQ-09 posted to a group the sender wasn't in | P1 (test correctness) | Fixed; statuses now recorded in the evidence |
| 7 | SQ-03 checked freezing but not which stream was requested after switching drones | P1 | Identity check added (network log) |
| 8 | FR-1.1/FR-1.2 exercised but no check attributed to them | P1 (evidence honesty) | Explicit checks added to SQ-01 |
| 9 | DELAYED, STALE, UNAVAILABLE had only unit-test evidence | P1 (G4) | SQ-16 with `socket-delay` and `socket-drop` |
| 10 | 6.5.2 / 6.5.3 second-pilot screen not checked | P2 | Left PARTIAL |
| 11 | No human usability evidence (measures 2, 5) | P2 (cannot be fixed by automation) | Left UNVERIFIED |
| 12 | Control API unauthenticated in the backend (blocked at the proxy) | P2 | Documented L9 |
| 13 | Owner shown DISCONNECTED ~2.5 min after their tab went to the background (Safari); no automatic recovery (event log: `ping timeout`) | P1 (user-reported) | Fixed `726d16b`: pingTimeout 60 s, reconnect on visible/focus/online. Probe: silent network loss → offline after 84 s, back 3.8 s after network returns; SQ-01/04/10 pass. Not verified in Safari itself |
| 14 | `switch.sh` reported "ready" before the simulator link was back; the next demo returned `infra` | P1 (demo tooling) | Waits for database, simulator, video and app, then 8 s settle |
| 15 | Two people (the user's demo rehearsal and the blind run) switched the shared QA stack at once; spoiled run 2 | P1 (evidence integrity) | Stack lock: `mutate.ts` holds `/tmp/aapda-qa-stack.lock`; `switch.sh` refuses while it is held (tested) |
| 16 | SQ-03 freeze limit (20 s) had no source and let `frozen-live` survive; SQ-08 replay oracle failed by 1 s in 2 of 13 bug runs | P1 (oracle correctness) | Both re-based on written sources (freshness policy; wall clock), see `MUTATION_RESULTS.md` |

## 11. Final run (after the audit fixes)

RF, `sentinelqa/artifacts/2026-12-11T06-34-17-316Z-final-regression/`, 2026-12-11 06:34–06:39 UTC, QA stack with no bug:

```
15/15 passed, 0 failed, 0 flaky, 0 infra, 0 inconclusive · checks 103/103 · coverage req 32/32, categories 17/17, moments 34/34
```

Every row marked VERIFIED in §2–§6 has at least one passing check in RF; they are listed in the appendix. Measured in RF: drone position error 0 m; message propagation p50 40 ms / p95 60 ms; frozen video left LIVE after 1543 ms; video recovery 6683 ms; reconnect catch-up of a missed order 13156 ms; heap growth over 2 minutes 0.0 MB; join from link 786 ms median on the phone (localhost, unthrottled).

Later fixes, made after users reported problems, are listed in §10 (items 13–16). They come with their own verification runs.

---

## Appendix: every check in RF, by requirement

Generated by `npx tsx sentinelqa/harness/evidence-appendix.ts sentinelqa/artifacts/2026-12-11T06-34-17-316Z-final-regression/report.json`.

Source: `artifacts/2026-12-11T06-34-17-316Z-final-regression/report.json` (label `final-regression`, suite regression, 2026-12-11T06:34:17.316Z → 2026-12-11T06:39:34.235Z).

#### FR-1.1 — Owner can start an incident

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | owner starts an incident from the UI and is taken into it | ui | incident page open, status active, owner role | page open, status active, role owner | pass |

#### FR-1.2 — Secure, shareable way to bring others in

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | the invite link has an unguessable token and brings people into this incident | security | token >= 43 base64url chars (256 bit); 2 of 2 joiners inside | token 43 chars, 2 of 2 inside | pass |

#### FR-1.3 — Get in with no account, no install

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-11 | joining asks for at most one typed field (name) before entering | usability | <= 1 text field | 1 | pass |

#### FR-1.4 — See who is part, joined, left, connected, disconnected

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | owner sees both joiners online | multi-user | 3 online (owner + 2) | after 1 ms | pass |
| SQ-01 | join retry from the same device does not duplicate the person | multi-user | 1 "Ravi (crew)" in roster | 1 | pass |
| SQ-01 | member count in the owner's snapshot | api | 3 | 3 | pass |
| SQ-07 | owner sees that Priya left | multi-user | marked left | 267 ms | pass |
| SQ-10 | owner sees the silent crew as offline | multi-user | offline within 40 s | 258 ms | pass |

#### FR-1.5 — Owner ends incident; live access stops

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-07 | crew's screen says the incident is closed | multi-user | within 15 s | 253 ms | pass |

#### FR-1.6 — Access covers one incident only

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-07 | a crew member's session cannot read another incident | security | 401/403/404 | 401 | pass |
| SQ-07 | ... nor its messages | security | 401/403/404 | 401 | pass |
| SQ-07 | opening the other incident's page shows nothing of it | security | title not shown | not shown | pass |

#### FR-2.1 — Incident status and duration visible

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | joiner sees the incident title and a running clock | ui | title + h:mm:ss clock | clock "00:03" | pass |

#### FR-2.2 — Participant positions as they change

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-02 | crew position appears on the pilot's map, marked LIVE | map | within 15 s | 270 ms | pass |
| SQ-10 | a crew standing still but reporting stays LIVE | map | LIVE | LIVE | pass |

#### FR-2.3 — Each drone's position and what it sees

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-02 | rendered drone-1 position vs simulator truth (6 samples) | map | every sample within 30 m | errors m: 0, 0, 0, 0, 0, 0 | pass |
| SQ-02 | heading shown vs simulator heading (where the drone looks) | telemetry | 47° ±10° | 47° | pass |
| SQ-03 | drone-1 video becomes LIVE | video | LIVE within 40 s | 1787 ms | pass |
| SQ-03 | after switching to drone-2 the browser requests drone-2's stream, not drone-1's | video | >= 1 request for drone-2, 0 for drone-1 | 20 for drone-2, 0 for drone-1 (20 media requests) | pass |
| SQ-03 | after switching to drone-2 (source frozen) the panel does not claim LIVE | video | never LIVE | device drone-2, labels DISCONNECTED,DISCONNECTED,DISCONNECTED,DISCONNECTED | pass |

#### FR-2.4 — Where the incident is and how it changes

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-06 | edit reaches another screen live (no reload) | map | new label within 15 s | 35 ms | pass |

#### FR-3.1 — Drones from simulator via common interface

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-02 | drone-1 is on the operator's map | map | present | present | pass |

#### FR-3.2 — Everything about a drone in one place with freshness

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-02 | battery shown vs simulator battery | telemetry | 69.5% ±2 | 70% | pass |
| SQ-14 | crew phone warns that the drone's coverage is about to end (battery set to 18%) | telemetry | coverage warning naming battery 10-18% | 1285 ms, warn | pass |
| SQ-14 | no low-battery warning once the battery is healthy again (no false alarm; a real landing may still be announced) | telemetry | no battery warning; landing warning only if the simulator says landing | 781 ms (sim battery 99.9, status taking_off) | pass |

#### FR-3.3 — Telemetry fields not fixed

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-14 | a telemetry attribute the product has never seen is shown with its value | telemetry | gas_sensor.ch4_ppm = 197 | 780 ms | pass |
| SQ-14 | the new field follows the drone (value changes on screen) | telemetry | 197 → 234 | 539 ms | pass |

#### FR-4.1 — Share what you see

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-09 | photo report reaches the commander with its photo | multi-user | report with 1 attachment | 1 attachment(s) | pass |
| SQ-09 | commander can open the photo | api | 200 image/png | 200 image/png | pass |

#### FR-4.2 — Talk to everyone or particular people

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-04 | order accepted by server | api | 201 | 201 | pass |
| SQ-04 | receipt while the crew's device cannot have it | multi-user | accepted (not delivered) | accepted | pass |
| SQ-04 | receipt becomes delivered once the device has it | multi-user | delivered | delivered | pass |
| SQ-04 | owner's screen shows the acknowledgement | multi-user | acknowledged within 15 s | 267 ms | pass |
| SQ-05 | recipient sees the direct message | multi-user | shown | 256 ms | pass |
| SQ-05 | alert banner reaches everyone | multi-user | both crews show the alert banner | 255 ms | pass |
| SQ-09 | drone view request reaches the pilot | multi-user | shown | 1 ms | pass |
| SQ-09 | "stay on us" (follow a person) request accepted | api | 201 | 201 | pass |
| SQ-09 | request without choosing a drone is accepted and left for the pilots | api | 201, no drone chosen | 201, drone none | pass |
| SQ-09 | voice note arrives as a playable clip for the commander | multi-user | voice message shown | 254 ms | pass |

#### FR-4.3 — Point out a place/area/thing

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-06 | hazard appears on another person's map | map | within 15 s | 298 ms | pass |
| SQ-06 | boundary appears on another person's map | map | within 15 s | 62 ms | pass |
| SQ-06 | line appears on another person's map | map | within 15 s | 311 ms | pass |
| SQ-06 | staging appears on another person's map | map | within 15 s | 272 ms | pass |
| SQ-06 | search_area appears on another person's map | map | within 15 s | 280 ms | pass |
| SQ-06 | hazard is drawn where it was placed | map | < 2 m | 0.0 m | pass |
| SQ-06 | an edit based on an old version is refused (no silent overwrite) | api | 409 | 409 | pass |
| SQ-06 | both versions of the hazard are kept | history | 2 versions | 2 | pass |

#### FR-4.4 — Shared items keep context

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-09 | reports keep their drone, map item, place and audience for the commander | api | drone, annotation, location, group kept | posted 201/201/201 · drone=drone-1 ann=yes loc=yes group=1 | pass |

#### FR-5.1 — Late joiner understands what happened

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-06 | late joiner sees the current hazard | map | current label | current | pass |
| SQ-06 | catch-up opens by itself for someone joining mid-incident | ui | shown on entry | shown | pass |
| SQ-06 | catch-up summary lists the hazard | ui | contains hazard label | Tank 3 ammonia idnk0v SPREADING (high) v2, updated 12:05:45 by Asha (owner)Nobody past this line  v1, updated 12:05:45 b | pass |

#### FR-5.2 — Reviewer sees full record

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-08 | reviewer can search the record for the order | ui | >= 1 match | 1 | pass |
| SQ-08 | record can be exported | ui | a JSON download | incident-fa98af19-8aa2-4fe1-abf4-38f5443c4f44.json | pass |
| SQ-08 | replay slider goes to the incident start and back to the latest moment | ui | Home = start 12:05:55 PM; End = now (12:06:03 PM) -2 s/+1 s | start "12:05:55 PM", end "12:06:02 PM" (shown at load "12:06:02 PM") | pass |

#### FR-5.3 — Closed history read-only

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-07 | reviewer can still read the record after close | history | 200 with events | 200, 32 events | pass |

#### NFR-8.1a — Every live item in exactly one freshness state, visible

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-02 | battery freshness while telemetry flows | telemetry | LIVE | LIVE | pass |
| SQ-12 | all 12 messages reached the other screen | perf | 12 | 12 | pass |
| SQ-12 | message propagation p95 on localhost | perf | <= 2000 ms | 60 ms | pass |
| SQ-12 | drone still LIVE after 2 minutes | telemetry | LIVE | LIVE | pass |
| SQ-16 | battery is LIVE before any fault | telemetry | LIVE | LIVE | pass |
| SQ-16 | values arriving 3 s late are shown as DELAYED, not LIVE | network | DELAYED within 15 s | DELAYED after 2674 ms | pass |
| SQ-16 | video that was never received (low data) is UNAVAILABLE, not LIVE | video | UNAVAILABLE and 0 media requests | UNAVAILABLE, media requests 0 | pass |

#### NFR-8.1b — Old or disconnected info never looks live

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-03 | frozen picture stops being labelled LIVE within the policy limit | video | not LIVE within 4000 ms (policy 2 s + 2 s allowance) | DISCONNECTED after 1540 ms | pass |
| SQ-04 | crew's screen shows the link is down | network | not "connected" within 15 s | 12 ms | pass |
| SQ-10 | drone position stops being LIVE when the simulator goes offline | telemetry | not LIVE within 20 s | DISCONNECTED after 41 ms | pass |
| SQ-10 | silent crew's last position stops being LIVE | map | not LIVE within 60 s | DISCONNECTED after 11 ms | pass |
| SQ-13 | drone on the map never jumps back to an older position (167 matched samples) | telemetry | no jump back > 1.5 s | none | pass |
| SQ-16 | no new values on a working link turns the value STALE (not LIVE, not DISCONNECTED) | network | STALE within 20 s | STALE after 8164 ms (seen LIVE,DELAYED,STALE) | pass |

#### NFR-8.1c — Thresholds defined and consistent

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-14 | drone panel and map show the same freshness state on each screen during an outage | telemetry | no lasting disagreement; leaves LIVE | 0 lasting disagreements; states seen DISCONNECTED | pass |

#### NFR-8.2 — Phones to desktops; nothing to install; usable on a phone

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | phone layout has no horizontal overflow | ui | <= 0 px | 0 px | pass |
| SQ-01 | Send button is a usable touch target on a phone | ui | >= 36 px tall | 44 px | pass |
| SQ-11 | axe WCAG A/AA on incident page (owner desktop) | a11y | 0 serious/critical | 0 | pass |
| SQ-11 | axe WCAG A/AA on incident page (crew phone) | a11y | 0 serious/critical | 0 | pass |
| SQ-11 | axe WCAG A/AA on the join page (phone) | a11y | 0 serious/critical | 0 | pass |
| SQ-11 | map takes at most 45% of the laptop screen height | ui | <= 405 px | 324 px | pass |
| SQ-11 | chat column is at least as tall as the map | ui | >= 324 px | 834 px | pass |
| SQ-11 | keyboard alone reaches the message box | a11y | within 80 Tab presses | reached | pass |
| SQ-12 | JS heap growth over ~2 minutes | perf | < 60 MB | 0.0 MB | pass |
| SQ-12 | no uncaught page errors | ui | 0 | 0 | pass |

#### NFR-8.3a — Useful on slow/unstable networks

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-11 | low-data mode holds video until the person asks | ui | "Watch anyway" offered | offered | pass |

#### NFR-8.3b — Recovers automatically

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-03 | video returns to LIVE after the fault clears | video | LIVE within 40 s | 6683 ms | pass |
| SQ-04 | order reaches the crew after automatic reconnect, no reload | network | shown within 40 s | 13156 ms | pass |
| SQ-04 | reconnects by itself after the phone was offline | network | connected within 30 s | 257 ms | pass |
| SQ-10 | drone returns to LIVE after the simulator is back | telemetry | LIVE within 40 s | 1025 ms | pass |
| SQ-16 | returns to LIVE when the delay ends | network | LIVE within 20 s | 1021 ms | pass |
| SQ-16 | returns to LIVE when values flow again | network | LIVE within 20 s | 792 ms | pass |

#### NFR-8.3c — Most important info is the last to go

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-14 | low data: no video is loaded, but the alert and the hazard still arrive | network | no video requests; alert and hazard within 15 s | video elements 0, media requests 0, alert 6 ms, hazard shown | pass |

#### NFR-8.4a — Access hard to guess, limited to incident

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-01 | a guessed invite link is refused | security | 404/410 | 404 | pass |
| SQ-05 | a participant cannot issue an order | security | 403 | 403 | pass |
| SQ-05 | a participant cannot promote themself | security | 403 | 403 | pass |
| SQ-08 | new commander has the role | multi-user | commander | commander | pass |
| SQ-08 | new commander can now give orders | security | 201 | 201 | pass |
| SQ-08 | reviewer is read-only | security | 403 | 403 | pass |

#### NFR-8.4b — Ending cuts off live access

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-07 | a person who left loses access | security | 401/403 | 401 | pass |
| SQ-07 | guest session is revoked when the incident closes | security | 401/403 | 401 | pass |

#### NFR-8.4c — Only that incident's data

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-05 | a non-recipient cannot see a direct message (screen and API) | security | hidden from Priya | screen hidden, api hidden | pass |
| SQ-05 | group message reaches the group member and not others | security | Ravi sees it, Priya does not | group 201, Ravi shown, Priya does not | pass |
| SQ-09 | a report to the decision group is hidden from others | security | hidden from Ravi | hidden | pass |

#### NFR-8.5a — Events recorded in order with timestamps

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-08 | event sequence numbers strictly increase | history | strictly increasing | 30 events, ordered=true | pass |
| SQ-08 | the record has the order and who acknowledged it (ledger: Ravi acknowledged) | history | message.sent and message.acknowledged by Ravi | sent=true, ack=by Ravi | pass |
| SQ-08 | leadership handover is in the record | history | member.role_changed | present | pass |
| SQ-08 | record order matches the order the test performed the actions | history | incident.created < member.joined < message.sent < message.acknowledged < member.role_changed | 0 < 1 < 20 < 22 < 23 | pass |

#### NFR-8.5b — Closed record cannot be edited

| Scenario | Check | Oracle | Expected | Observed | Result |
|---|---|---|---|---|---|
| SQ-07 | closed incident refuses new messages | security | 4xx | 401 | pass |

#### Moments → scenarios that ran them

| Moment | Scenarios (outcome) |
|---|---|
| S-6.1.1 Pilot can't see the crews | SQ-02 pass |
| S-6.1.2 Commander counting heads | SQ-01 pass |
| S-6.1.3 A searcher stops moving | SQ-10 pass |
| S-6.1.4 Where is the drone looking? | SQ-02 pass |
| S-6.2.1 "Which tank?" | SQ-06 pass |
| S-6.2.2 "Nobody past this line" | SQ-06 pass |
| S-6.2.3 The area changes | SQ-06 pass |
| S-6.2.4 Where to set up | SQ-06 pass |
| S-6.2.5 "Search here next" | SQ-06 pass |
| S-6.3.1 Firefighter sees what drone can't | SQ-09 pass |
| S-6.3.2 Drone spots a person | SQ-09 pass |
| S-6.3.3 Site staff know the building | SQ-09 pass |
| S-6.3.4 A view from inside | SQ-09 pass |
| S-6.3.5 The water is rising | SQ-09 pass |
| S-6.4.1 One to everyone | SQ-05 pass |
| S-6.4.2 One to one | SQ-04 pass, SQ-05 pass |
| S-6.4.3 One to a group | SQ-05 pass |
| S-6.4.4 Hands full, eyes busy | SQ-09 pass |
| S-6.4.5 Did it land? | SQ-04 pass |
| S-6.5.1 "Look behind building C" | SQ-09 pass |
| S-6.5.2 "Stay on us" | SQ-09 pass |
| S-6.5.3 Two drones, one question | SQ-09 pass |
| S-6.6.1 "Is that still true?" | SQ-04 pass, SQ-10 pass, SQ-13 pass, SQ-14 pass, SQ-16 pass |
| S-6.6.2 The frozen picture | SQ-03 pass |
| S-6.6.3 Battery low | SQ-14 pass |
| S-6.6.4 A participant goes silent | SQ-10 pass |
| S-6.7.1 Bringing in the gas company | SQ-01 pass |
| S-6.7.2 Hazmat lead arrives | SQ-06 pass |
| S-6.7.3 Shift change | SQ-08 pass |
| S-6.7.4 Someone leaves | SQ-07 pass |
| S-6.7.5 It's over | SQ-07 pass |
| S-6.8.1 One week later | SQ-08 pass |
| S-6.8.2 The disputed order | SQ-08 pass |
| S-6.8.3 Learning from it | SQ-08 pass |
