# Freshness policy

Every live item on screen is in exactly one of five states. This page is the
single source for the thresholds; the code that implements it is
`frontend/src/aapda/live/freshness.ts` and `derive.ts`, and the numbers below
are the constants in those files (tests in `freshness.test.ts`, `derive.test.ts`).

| State | Meaning (official) | Shown as |
|---|---|---|
| LIVE | Updating as expected | green pill |
| DELAYED | Updates are behind schedule | amber pill, age shown |
| STALE | No recent valid update | grey pill, age shown; video gets a FROZEN overlay |
| DISCONNECTED | Source or viewer connectivity lost | red pill; last known value kept and labelled |
| UNAVAILABLE | Source or information absent | muted pill with the reason |

## How a state is chosen

Ages are measured on **one clock**. The server stamps when it received a value
and, when it relays it, when it sent it; the browser places the value at
`now − (sentAt − receivedAt)` on its own clock. Server and browser clocks are
never compared, so a wrong phone clock cannot make old data look new.

The UI re-evaluates every second, so a silent feed changes state without any
message arriving.

Rules, in order (first match wins):

1. **Viewer offline** (the live channel is down): DISCONNECTED, "You are not
   connected; showing the last known value". Roster presence becomes "Was
   online · unknown now".
2. **Source link down**: DISCONNECTED with the cause.
   - Server lost its link to the drones (`incident:drone-link`, sent on
     every change and on connect): every value of every drone.
   - The drone's heartbeat says it is disconnected: that drone's values.
   - Video: the server's MediaMTX view says the path has no publisher.
3. **Never received**: UNAVAILABLE.
4. **Age** against the source's cadence `i`:
   - older than `max(5 s, 5·i)` → STALE
   - older than `2.5·i` → DELAYED
5. **Lag**: the value is recent, but it was measured more than 2 s before the
   server got it (device timestamp) → DELAYED, "data arrives N s after it was
   measured". Values without a device timestamp (battery, flight status)
   inherit the lag measured in the last 5 s on the same drone's heartbeat or
   position.
6. Otherwise LIVE.

## Thresholds per source

Cadences are the simulator's measured publish rates (`docs/00-repository-audit.md`).

| Source | Cadence `i` | DELAYED after | STALE after | Notes |
|---|---|---|---|---|
| Drone position, attitude | 500 ms | 1.25 s | 5 s | |
| Heartbeat, battery, flight status, dock | 1 s | 2.5 s | 5 s | |
| Drone warnings | none (event) | — | — | Shown as the heartbeat's state: "any new warning would arrive now" only while the link is LIVE |
| Participant position | 5 s | 12.5 s | 25 s | A stationary person keeps reporting, so stays LIVE; "stopped sharing" is UNAVAILABLE with the time, not STALE |
| Video | 25 fps | no new frame for 2 s, or < 40 % of nominal fps | no new frame for 3 s | See below |

Participant position also has explicit states:

- **Stopped sharing**: recorded as an event (`location.sharing_stopped`).
  The person shows UNAVAILABLE, "Stopped sharing their position at HH:MM;
  last known position shown".
- **Left the incident**: shows as left.

## Video: frozen versus still

A frozen stream and a still scene look the same in one screenshot. Several
independent signals are combined:

| Signal | Where it comes from | Tells us |
|---|---|---|
| Decoded frames | `video.getVideoPlaybackQuality().totalVideoFrames`, every 200 ms | The picture is really advancing (fps) |
| Bytes and stream identity | WebRTC `getStats()` inbound-rtp, every 1 s | Data arrives (network vs decoder); SSRC change = "Stream restarted"; frame size (< 640 px wide = "low quality") |
| Source health | Server polls MediaMTX `/v3/paths/list` every 1 s → `incident:video-source` | Whether the drone side is publishing and its bitrate |
| Pixel sampler | 32×18 grey thumbnail, every 1 s | Only *explains* a still scene ("a still view, not a freeze"); it never makes a stream frozen |

Video rules:

- **Source stopped** → DISCONNECTED, "SOURCE STOPPED". This means one of:
  - the source has no publisher;
  - the publisher is silent and our picture has stopped too.

  A single stray frame (for example, the player re-attaching) does not count
  as a moving picture; at least 40 % of nominal fps does.
- **The live channel is down but video frames still arrive** → LIVE, with a
  note. Video has its own WebRTC connection, so calling it disconnected would
  also be wrong.
- **No new frame for 2 or 3 s** → DELAYED or STALE. The reason says which side
  failed:
  - "the video connection is being re-established";
  - "data still arrives but no new picture is decoded";
  - "the drone is sending, but your connection is not receiving it".
- **Low-data mode** → UNAVAILABLE, "Video paused to save data", with a
  "Watch anyway" button.

## Coverage-loss warning (drone in the air)

| Condition | Level | Text |
|---|---|---|
| Heartbeat STALE or DISCONNECTED while flying | danger | "Lost contact with X while it was flying… Its coverage may already be gone." |
| Landing | danger | "X is landing. Coverage of its area is ending now." |
| Remaining flight time ≤ 2 min or battery ≤ 10 % | danger | "X has about N min of flight left. Plan for its coverage to end." |
| Remaining flight time ≤ 5 min or battery ≤ 25 % | warn | "Coverage from X ends in about N min." |

The simulator auto-lands at 5 % battery, and its own low-battery warning
fires at 20 %.

## Network priority and low bandwidth

**Priority.** Orders, acknowledgements, hazards and messages are events.
They are always delivered and replayed by sequence after a reconnect.
Periodic samples (telemetry, video health) are skipped for a viewer whose
outgoing buffer already holds more than 50 packets, so they never queue ahead
of an event. The next sample supersedes the skipped one, and freshness shows
the gap.

**Low-data mode.**
- What it changes:
  - video is paused;
  - field photos and videos load only on tap, with their size shown;
  - photos are uploaded at a 1024 px maximum edge and quality 0.7.
- What suggests it:
  - the browser's Save-Data setting;
  - a 2G connection;
  - three slow (> 1.5 s) or failed round-trip probes in a row (one probe
    every 10 s).

  A suggestion never switches it on; only the user does.
