# Phase 2: Shared live picture

## What was built

- **Map-first workspace** (`/i/:id`): a Cesium map in 2D, using the same engine and tiles as the starter cockpit. People are on the left, the map is in the middle with the activity feed below it, and drones are on the right.
- **Drones on the map**: position, height, and a camera cone. The cone is clearly labelled as approximate, because it is worked out from heading and height. The owner can attach or detach simulator drones while the incident runs.
- **Drone panel**: status, battery, height, speed, heading, position, heartbeat, warnings and video. **Each part has its own freshness badge.** A table lists every telemetry field received, including fields we didn't plan for. Fields that never arrived say UNAVAILABLE. Bad or out-of-order values are ignored, with a note saying so.
- **Video access control**: MediaMTX now asks the backend before every viewer starts. A browser needs a 60-second grant from its incident session, tied to that session, that incident and that drone. When an incident closes, or someone leaves, or a drone is detached, viewers who are already watching are cut off. Publishing is allowed only from inside the video container.
- **People on the map**: real GPS, only after the user picks it (the browser then asks for permission), or a simulated walk that is labelled SIM everywhere. Positions are sent every 5 s even when standing still, so "not moving" never looks like "not reporting".
- **Shared map items**: hazards, markers, staging points, no-go lines, circles, areas, search areas (assigned to a group) and the incident boundary. Each can be created, edited, redrawn and removed. Every change is a new version, and the history shows which version is current and which are superseded. Boundaries and search areas are for commanders and the owner only.
- **Filters, legend, and a text list of everything on the map.** The list is the accessible alternative to the map. Tests also use it, because its coordinates are read back from Cesium itself.

## How it works

- Telemetry is not stored in the incident event log; it is relayed. The relay hooks in after the starter's fault injection, so a delayed or dropped message looks the same in AapdaSetu as in the cockpit.
- **Freshness is timed on the viewer's own clock.** Each message carries `receivedAt` and `sentAt`, both from the server's clock. The browser takes the age as `sentAt − receivedAt` and adds it to the moment the message arrived. Testing showed why this matters: the Colima VM clock jumped by up to 0.7 s relative to the Mac, so comparing server time with browser time put ages off by about 2 s.
- **Video freshness counts decoded frames** (`getVideoPlaybackQuality`), not painted frames. Browsers slow painting down for hidden tabs, and an earlier version reported a healthy 25 fps stream as "stuttering".
- **Map edits use optimistic concurrency.** An edit says which version it started from, and if someone else changed the item first, the server answers 409 and nothing is overwritten.
- **Database rules**: map versions and location history can only be added to, and everything is frozen once the incident closes (migration `0004`).

## Evidence

- Tests: backend 42 (15 of them new in `map.test.ts`), frontend 29 (freshness, telemetry ingest, reducer), simulator 13, protocol 2. Typecheck is clean.
- Browser (owner on `localhost:4410`, participant on `127.0.0.1:4410`):
  - The drone drawn on the map was at the same position as `/api/control/state`, both on the ground and mid-flight.
  - The participant saw the owner's hazard at identical coordinates. The owner's edit arrived as version 2, with version 1 marked superseded.
  - The participant's toolbar has no boundary or search-area tools, and they can't edit the owner's items.
  - `socket-delay` of 3 s: position showed DELAYED within 2 s, saying "Data arrives 3 s after it was measured", then LIVE again afterwards.
  - `video-freeze`: DELAYED after about 1.7 s, STALE after about 3.7 s, LIVE again about 0.5 s after it recovered.
  - Closing an incident ended the participant's real WebRTC session about 120 ms later, and that tab showed "This incident is closed."
  - Requests to MediaMTX with no grant or a bad grant get 401.

## Bugs found and fixed during this phase

1. **Lost socket messages.** The socket handlers were registered after async setup, so a location sent right after connecting was dropped, and a disconnect in that window would leave someone marked online. Handlers are now registered first.
2. **Ages off by about 2 s** from clock drift between the VM and the Mac. Fixed with server-side differences (see above).
3. **False "stutter" on hidden tabs** from counting painted frames. Fixed by counting decoded frames.

## Known issues (not hidden)

- An intermittent test failure: in about 1 of 40 combined runs, `incident.test.ts` "double-submitted join" got 404 for all three joins. It did not happen in 300 stress joins, 25 isolated runs, or 27 more combined runs. The test now prints the token and response bodies when it fails, so the next occurrence can be diagnosed.
- After a video-container restart, the backend has to be restarted before drone paths come back (starter behaviour). Logged for Phase 4.
- When someone turns sharing off, their last position shows as STALE rather than "stopped sharing". Logged for Phase 4.
- Labels can overlap when people stand close together. Real-phone GPS has not been tried yet.

## Likely interview questions

1. **How do you know video is really live?** I count decoded frames. A frozen stream keeps its connection "connected", which is why the starter said "live" for 5–6 s. Counting frames, it reads STALE after 3 s.
2. **Why not compare timestamps from the server and the browser?** Their clocks differ, and here they moved by up to 0.7 s within seconds. I only subtract times taken on the same clock.
3. **How do you stop someone watching video after the incident closes?** MediaMTX checks with the backend before each viewer starts, and the backend remembers which session each accepted viewer belongs to. On close, and every 5 s, it lists the viewing sessions and kicks any that are no longer allowed.
4. **Two people edit the same zone. What happens?** The second edit is based on an old version, so the server returns 409 and that person is told to reload. Nothing is silently overwritten, and both versions stay in history.
5. **Why is telemetry not in the event log?** It is high-rate and changes constantly. The event log is for decisions and changes people make. Telemetry samples for the record come in Phase 5.
6. **How can a test check the map, which is a canvas?** After each update, the app reads the positions back out of Cesium and lists them. The test compares that list with the simulator's own state, an independent source.
