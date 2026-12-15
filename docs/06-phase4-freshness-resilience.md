# Phase 4: Freshness and network resilience

## What was built

- **Five honest states everywhere.** Every drone value, every person's
  position, the video and drone warnings are each LIVE, DELAYED, STALE,
  DISCONNECTED or UNAVAILABLE. Each state has a plain-English reason on hover.
  - The thresholds come from each source's real cadence and live in one table:
    [freshness-policy.md](freshness-policy.md).
  - States change on a 1 s clock, so a feed that goes silent turns DELAYED,
    then STALE, with no message needed.
- **The cause is named, not just the symptom.** Each cause has its own label:

  | What happened | What the viewer sees |
  |---|---|
  | You are offline | DISCONNECTED, "showing the last known value"; roster says "Was online · unknown now" |
  | The server lost the drones | DISCONNECTED, "The server lost its link to the drones at 13:37:05" |
  | The drone stopped sending video | SOURCE STOPPED |
  | Your connection is not receiving video | FROZEN, "the drone is sending, but your connection is not receiving it" |
  | Data arrives late | DELAYED, "data arrives 3 s after it was measured" |
  | A person stopped sharing | UNAVAILABLE, "stopped sharing at 13:39; last known position shown" |

- **Frozen versus still video.** Four signals are combined:
  - decoded-frame progress;
  - WebRTC stats (bytes, stream identity, picture size);
  - the server's view of the drone's video source (MediaMTX, every second);
  - a tiny pixel sampler.

  The sampler only *explains* a still scene ("a still view, not a freeze").
  It can never mark a stream as frozen. Restarts show as "Stream restarted",
  and a 320×180 stream is labelled "low quality".
- **Stationary is not disconnected.**
  - A person standing still keeps reporting, so they stay LIVE.
  - Stopping sharing is recorded as an event and shown as UNAVAILABLE with
    the time.
  - Someone silent turns DELAYED after 12.5 s and STALE after 25 s.
- **Coverage-loss warning.** A banner appears when a flying drone:
  - has 5 or 2 minutes of flight time left (or its battery is at 25 % or 10 %);
  - is landing;
  - loses contact.
- **Recovery without user action.**
  - Automatic reconnect, including after the server *refused* the connection,
    with backoff.
  - Catch-up by event sequence.
  - The outbox from Phase 3 resends messages.
  - Location sharing resumes after a reload.
  - Live sessions are re-checked every 15 s.
  - When the video service restarts, the backend re-adds the lost streams by
    itself.
- **Priority and low bandwidth.**
  - Orders, acknowledgements and hazards are events: always delivered, and
    replayed in order.
  - Periodic samples (telemetry, video health) are skipped for a viewer whose
    send buffer is backed up, so they never queue ahead of an order.
  - **Low-data mode**:
    - pauses video ("Watch anyway" is one tap);
    - loads report photos only on tap, with their size shown;
    - uploads smaller photos (1024 px).

    It is *suggested* (never forced) when the browser has Data Saver on,
    the connection looks like 2G, or the live channel's round trip stays
    over 1.5 s. The link pill shows the round-trip time.

## How it works

- **One clock.** The server stamps when it received a value and when it relays
  it; the browser places the value by the difference. A phone with a wrong
  clock cannot make old data look live.
- **Source signals come from the server, separately from the viewer's own
  link.** These are:
  - `incident:drone-link` (is the server connected to the drones?);
  - `incident:video-source` (is the drone publishing video, at what bitrate?);
  - the drone's own heartbeat.

  Each one is sent again to a viewer when it connects, so a reload during an
  outage shows the outage at once.
- **Video has its own connection.** If the live channel drops but frames keep
  decoding, video stays LIVE with the note "your live channel is reconnecting".
  It is DISCONNECTED only when its own frames stop.
- **Values without a timestamp borrow the link's lag.** Battery and flight
  status carry no device time. If the same drone's heartbeat or position (sent
  over the same link) arrived late in the last 5 s, those values are DELAYED
  too.

## Fault drills run in the browser (field responder on `localhost:4410`)

Every drill used the starter's own fault controls (`/api/control/fault`).

| Fault | What the screen showed | Recovery |
|---|---|---|
| socket-kick + socket-refuse 12 s | Link "Disconnected · reconnecting". Every drone value DISCONNECTED "showing the last known value". Roster "Was online · unknown now". Video stayed LIVE (frames still arriving) with the reconnecting note. | Reconnected by itself 16 s after the kick; caught up. All LIVE again within a second. |
| video-freeze 20 s | About 1 s in: SOURCE STOPPED, "the server receives nothing". Held steady for the whole outage. | LIVE about 3 s after the source returned. |
| video-stutter (3 fps) | DELAYED "Stuttering: 3.5 fps of 25". A 4 s FROZEN gap while the stream was re-created. | LIVE after the fault ended. |
| video-degrade | LIVE · "320×180 · low quality". | Normal size after the fault. |
| sim-offline 20 s | DISCONNECTED "The server lost its link to the drones at 01:37:05 PM". A page reloaded during the outage showed the same at once. | LIVE when the link returned. |
| socket-delay 3 s | Heartbeat, position, battery and status all DELAYED "data arrives 3–4 s after it was measured". | — |
| socket-drop 80 % | Values moved between LIVE, DELAYED and STALE according to what actually arrived. Battery (1 s cadence) hit STALE; position (500 ms) did not. | — |
| Video service restart (`docker compose restart video`) | Honest STALE for about 4 s. Backend log: "re-added missing path(s) after video service restart: drone-1, drone-2, drone-3, drone-4". | LIVE about 9 s after the restart. |
| Stop sharing (SIM position on, then off) | UNAVAILABLE "Stopped sharing their position at 01:39 PM; last known position shown". Timeline event recorded. Owner's snapshot showed the sharing state. | — |
| Low-data mode | Video paused (no video element, no data used), UNAVAILABLE "Video paused to save data". "Watch anyway" gave LIVE 25 fps. The choice persisted. | — |

**Not run live:** the coverage warning for a drone *in flight*. The simulator
drains the battery at 0.1 %/s, so reaching the thresholds takes over 12
minutes of flight. It is covered by unit tests (`derive.test.ts`) only.

## Bugs found and fixed during this phase

1. **Healthy telemetry looked STALE (my own first design).** I had made
   telemetry socket.io `volatile` to keep it behind orders. But volatile
   drops any packet sent while the previous one is still being written. The
   simulator publishes heartbeat, battery and status in the same tick, so 2
   of every 3 were thrown away on a perfect link.
   - A regression test showed **5 of 25** samples arriving with the old code
     and **25 of 25** with the fix.
   - The fix skips samples only for a viewer whose send buffer is really
     backed up.
2. **Video called DISCONNECTED while it was playing.** Video uses its own
   connection; now its own frames decide.
3. **No reconnect after a refusal.** socket.io stops retrying when the server
   refuses the handshake. The page stayed disconnected forever. Fixed with
   our own backoff retry.
4. **"Source stopped" faded to a vaguer label after 4 s.** A vanished video
   path was reported once, and that report aged out. It is now reported
   every second while the stream is meant to be on.
5. **One stray frame looked like "stuttering".** When the source has no
   publisher, a single decoded frame (from the player re-attaching) no longer
   counts as a moving picture.
6. **Battery and status said LIVE under a 3 s delay.** They have no
   timestamp. They now borrow the lag measured on the same link.
7. **Drone link loss showed only as "no update".** Added the server's
   drone-link state, so it is DISCONNECTED with the cause.
8. **Smaller ones:**
   - A member who never shared would have recorded "stopped sharing" on page
     load.
   - A misleading cause showed while the player reconnected.
   - A paused video still showed its old picture size.

## Evidence

- **Tests.** Backend 79 (up from 61):
  - `video-source.test.ts`: bitrate from byte counters, a counter reset, a
    vanished path, the service being down, and re-adding paths after a
    restart.
  - `resilience.test.ts`:
    - sharing changes recorded only once;
    - never-shared;
    - live delivery;
    - refuse and kick on incident sockets, with catch-up;
    - same-tick telemetry;
    - a congested viewer still gets events;
    - ping;
    - video-source routing and replay;
    - drone-link.

  Frontend 55 (up from 34): combined video signals, the stray frame, a
  reconnecting player, person stopped/silent, coverage warnings, the drone
  link, borrowed lag, and low-data suggestions.

  Typecheck is clean.
- **Browser drills:** see the table above.

## Simplifications (documented, not hidden)

- **Low-data mode does not shrink the video stream itself.** The server sends
  one quality per drone; the mode pauses video instead. Adaptive bitrate would
  need transcoding per viewer.
- **Round-trip probes run every 10 s**, so low-data suggestions take about
  30 s to appear.
- **The pixel sampler needs the video to be drawable on a canvas.** If a
  browser blocks this, the "still view" note is simply not shown; freshness
  does not depend on it.

## Likely interview questions

1. **How do you tell a frozen stream from a drone hovering over a still
   scene?** By whether frames keep being decoded, not by whether the picture
   changes. A hovering drone still delivers 25 new frames a second, so it is
   LIVE. The pixel sampler only adds "a still view, not a freeze". When
   frames stop, the server's view of the source and the WebRTC byte counter
   tell us whether the drone stopped or our own link did.
2. **How do you tell a person standing still from a person who
   disconnected?** A still phone keeps sending its position every 5 s, so it
   stays LIVE. Silence is what makes it DELAYED and then STALE. Turning
   sharing off is recorded explicitly and shown as UNAVAILABLE with the time.
3. **How do you stop old data from looking live when clocks are wrong?** Ages
   are computed from server-side differences and placed on the browser's own
   clock. We never compare a phone's clock with the server's.
4. **What happens to an order on a congested link full of telemetry?** Orders
   are events: never skipped, numbered, and replayed after reconnects.
   Telemetry is skipped for that viewer while its buffer is backed up, and
   the freshness label shows the gap.
5. **Why not just use socket.io's `volatile` flag for telemetry?** I tried it,
   and the drills showed it was wrong. It drops any message sent while the
   previous one is still being written, so bursts lose samples even on a
   healthy link. A test now guards this.
6. **What does the user see when the server itself is unreachable?** Every
   value says DISCONNECTED, with the last known value kept. The roster says
   online status is unknown. Unsent messages stay in the outbox as "Not sent".
   Everything recovers by itself when the connection comes back.
