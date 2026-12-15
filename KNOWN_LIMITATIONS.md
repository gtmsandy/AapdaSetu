# Known limitations and simplifications

Honest list as of the final audit (2026-12-11). Each item says what is missing or simplified, why, and what would be needed. Nothing here is presented elsewhere as done.

## Product simplifications (deliberate, allowed by the brief)

| # | Simplification | Consequence | Next step |
|---|---|---|---|
| L1 | **Owner sign-in is one shared operator key** from `.env` (`OWNER_ACCESS_KEY`), not Cockpit accounts. | Anyone with the key can start incidents. In production mode the key must be ≥ 16 characters. | Use the operator's existing Cockpit identity (OIDC). |
| L2 | **Guests join by name with the invite link**; possession of the link is the credential. | Anyone the link is forwarded to can join until the owner revokes the link or closes the incident. A name is not verified. | Optional per-person links, owner approval for new joiners, one-time PIN by SMS. |
| L3 | The readable invite link is kept **only in the owner's browser** (the server stores a hash). | On another device the owner sees "made on another device" and must make a new link. | Encrypt the token at rest with a server key so it can be shown again. |
| L4 | **No video recording.** Review shows telemetry history, events and messages, not past video. | A reviewer cannot see what the drone saw at a past moment. | Record MediaMTX segments per incident with retention rules. |
| L5 | **"Stay on us" is a request, not automatic tracking.** | The pilot must keep the drone on the crew; the app does not fly the drone (non-goal). | Show the requested person's position on the pilot's view with a "lost them" alert. |
| L6 | Alert sound is produced with WebAudio and is **not verified by ear**; alerts are a pinned banner, not full-screen. | S-6.4.4 is covered by short quick messages and a banner, not a full-screen takeover. | Full-screen alert on phones, vibration API. |
| L7 | One backend process, one simulator, one PostgreSQL. | No horizontal scaling; browser tests use at most 4–5 simultaneous people. | socket.io Redis adapter; load test with 50+ participants. |
| L8 | Drone "where is it looking" is a yaw-based view cone (approximation, labelled as such). | Camera gimbal pitch and field of view are not in the starter telemetry. | Use gimbal attitude and camera FOV when the drone reports them. |
| L9 | The simulator control API (`/api/control/*`, `/dashboard`) is **unauthenticated in the backend**; production blocks it at the HTTPS proxy (`deploy/Caddyfile`). | Safe only behind the provided proxy configuration. | Require the operator session or a separate admin secret in the backend itself. |
| L10 | Added a test control to the simulator (`POST /api/control/telemetry`: battery level, extra telemetry fields). | It is a test bench feature, not part of the FlytBase interface. Blocked in production with the rest of `/api/control/*`. | — |

## Testing-system limitations

| # | Limitation | Effect on claims |
|---|---|---|
| T1 | **No runtime AI agent.** SentinelQA is deterministic: scripted requirement scenarios plus a seeded random explorer with four invariants. Claude (Opus) wrote and reviewed the tests during development; no model runs at test time. | The "intelligent exploration" part is a seeded walk, not reasoning about intent. |
| T2 | **Map oracle reads Cesium's entity positions back from the scene**, not screen pixels. | A rendering bug that draws an entity somewhere other than its stored position would not be caught. No visual-regression snapshots. |
| T3 | **Video identity** is checked by freezing one drone's source and by the stream URL the browser requests, not by comparing image content. | A bug that requests the right stream but paints another video element would not be caught. |
| T4 | All browser tests run in **Chromium** (desktop and emulated phone). | No Safari/iOS or Firefox evidence. |
| T5 | **Slow-network join time** is measured with Chrome DevTools throttling (Slow-4G-like) on localhost, not on a real phone on a real mobile network. | Success measure 1 is an emulated measurement. |
| T6 | **No human usability study.** Success measures "share of participants who get in without help" and "can a late joiner explain the situation" were not measured with people. | Reported as UNVERIFIED, with what the automated proxy shows. |
| T7 | Long-running test is **2 minutes** (heap growth, freshness, message latency); no multi-hour soak. | Memory leaks that grow slowly would not show. |
| T8 | Several requirement checks are **backend integration tests** (real PostgreSQL, real sockets) rather than browser tests (database immutability triggers, token hashing, CSRF, cookie flags). | They are evidence for the requirement, but the brief does not count unit/source tests as the testing system; the browser-level checks are listed separately in `FINAL_COMPLIANCE_AUDIT.md`. |
| T10 | **`missing-reconnect` survives** the blind mutation run: the phone's sequence-gap check reloads the full snapshot, which hides an empty server catch-up. | Recovery is verified end to end; that it happens by delta rather than full reload is not. See `MUTATION_RESULTS.md`. |
| T11 | The starter's `video-stutter`, `video-degrade` and `video-flicker` faults are **not used** by any scenario (`video-freeze`, `sim-offline` and the socket faults are). | DELAYED video from stutter, and degraded-quality labelling, have no browser evidence. |
| T12 | Owner/participant **presence for a device that vanishes without closing its connection** (phone sleeps, network drops silently) changes to offline only after the socket ping timeout: measured **84 s** (25 s ping interval + 60 s timeout). Back online 3.8 s after the network returns. | Chosen so that a backgrounded tab is not marked offline too early (it was, after 1–2 min, before commit `726d16b`). Safari's background-tab behaviour was not tested directly; the fix was verified in Chromium with an offline/freeze probe. |
| T9 | The GitHub Actions workflow (`.github/workflows/ci.yml`) is written but **has never run**. | No CI evidence; all evidence is from local runs. |

## Environment notes

- The user's local stack runs in **development mode** (their `.env` sets `NODE_ENV=development` to allow a short owner key). Mutations are still off there (no `AAPDA_MUTATIONS_ENABLED`). The production-style startup was verified separately (see `TEST_EVIDENCE_SUMMARY.md`).
- Host ports are shifted (4400/4410 and 4500/4510) because another stack on this machine uses the official 4000/4010.
- No public deployment was made (optional; needs the owner's approval and a free host).
