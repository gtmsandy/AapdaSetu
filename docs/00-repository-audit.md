# Phase 0: Repository and environment audit

Status: **complete**. Healthy baseline verified on 2026-12-10 (on shifted host ports, see Port layout).
Date: 2026-12-10. Starter commit: `16db625`.

## Sources inspected

| Source | Status |
|---|---|
| Starter repo: README, AGENTS.md, CLAUDE.md, docs/reference.md, 4 service READMEs, all source | Read |
| Hiring Assignment PDF (`~/Downloads/FlytBase Software Assignment - Campus.pdf`, 8 pages) | Read; text kept in git-ignored `docs/sources-private/` (marked confidential) |
| Live Incident Response PRD (Google Doc) | Read via public text export; kept in git-ignored `docs/sources-private/` |
| Recruitment email | **Not available to the agent.** User to supply if it contains extra constraints. |
| Job description | **Not found.** The two JDs in `~/Downloads` are for Gnani.ai, not FlytBase; ignored. |

Facts from the assignment that shape priorities:
- Time window: **2 days from receipt** (PDF created 2026-12-09 19:44 UTC).
- Evaluators **read the design doc and watch the video; they do not review code**.
- Deliverables: design doc of at most 2 pages, video of at most 5 minutes with about 1 minute of bug-detection demo.
- Injected bugs must be switchable; the test system must not be told which is active and must report healthy when none is.

PRD counts confirmed: 6 problems, 6 goals, 5 personas, **34 moments** (§6.1–6.8: 4+5+5+5+3+4+5+3), **20 FRs**, 5 NFR groups, 6 success measures, 5 non-goals.

## Environment

| Check | Result |
|---|---|
| CPU | arm64 (Apple silicon) |
| RAM / free disk | 16 GB / 94 GB |
| Git | 2.55.0 |
| Node / npm | 24.18.0 / 11.16.0 (starter targets Node 20; works on 24, see below) |
| Docker CLI | 29.7.2 (Homebrew) |
| **Docker daemon** | **Not running. Docker Desktop is not installed**: `~/.docker/cli-plugins/*` are dangling links to `/Applications/Docker.app`. `docker compose` is unavailable. |
| Port 5432 | Used by a local PostgreSQL. Our compose Postgres must use another host port. |
| Ports 4000, 5173, 4100, 8889, 9997 | Used by an earlier project (`~/Desktop/FlytByte`) running in Node mode with a native `mediamtx`. |

## Baseline results (actually executed)

| Check | Result |
|---|---|
| `npm install` | OK (npm 11 blocks esbuild's postinstall; vitest and vite still work) |
| `npm run typecheck` (4 workspaces) | Pass |
| `npm test` | **36/36 pass**: protocol 2, backend 9, simulator 13, frontend 12 |
| Docker images (`docker compose build`) | 4/4 built natively for arm64 in 39 s |
| `docker compose watch` | All 4 services up; backend healthy; `Watch enabled` |
| `/api/health` | `{status: ok, simulator: connected, video: up}` |
| Cockpit / control panel | HTTP 200 / 200 |
| Devices | 4 drones + 4 docks in the list and on the map (Google satellite tiles render) |
| Socket badge | `socket connected` |
| Telemetry | Numbers, not dashes; drone-1 heading 47°, ASL 560 m on the dock |
| Video | MediaMTX paths drone-1..4 ready (H264). Browser decoded **77 frames in 3.06 s** (about 25 fps) at 1280×720 |
| Video switching | Frame fingerprint distance after switching drone-1 → drone-2 was **71.9**, against **18.4** natural drift within one clip in 0.4 s, so the footage really changed. Lesson: raw thresholds are fragile because the clips move a lot; the video oracle should match fingerprints taken independently from the sample files. |
| Takeoff / land | `takeoff` → `{ok:true}`; repeating it while airborne → `not_on_ground`. UI showed `in_flight`, 30 m, 10 m/s, heading 134°, home distance +30 m in 3 s (= 10 m/s). `land` → `{ok:true}`. |

### Fault experiments (browser sampled once a second)

| Fault | Observed in starter cockpit | Verdict |
|---|---|---|
| `socket-kick` | `reconnecting` → `connected` in about 2 s; values resume | OK |
| `socket-refuse` 6 s | `reconnecting` for about 8 s, then recovers | OK |
| `socket-drop` 100 % | Badge `socket connected`; drone distance **frozen at 600 m for 5 s** with no indication | **Stale data shown as current** |
| `socket-delay` 3000 ms | Badge `socket connected`; values lag about 3 s with no indication | **No DELAYED state** |
| `sim-offline` 6 s | `/api/health` → `simulator: disconnected`, but UI badge `socket connected`; values frozen about 5 s | **Source loss invisible** |
| `video-freeze` 10 s | Label **`live` with 0 frames decoded for about 5–6 s**, then `reconnecting`, recovered about 11 s in | **Frozen video shown as live** |

After the experiments: all faults cleared, sim reset + started, 4 drones standby at 100 %, 4 video paths ready, health OK.

These four verdicts are the baseline defects that AapdaSetu's freshness model (NFR-8.1) must fix, and they are good regression targets for SentinelQA.

### Port layout on this machine

An Antigravity IDE agent keeps the earlier project `~/Desktop/FlytByte` running on the official ports, so host ports are now `.env` variables whose defaults are the official layout. A clean clone with no `.env` behaves exactly like the starter. This machine's git-ignored `.env`:

| Service | Official | Here |
|---|---|---|
| Backend / control panel | 4000 | **4400** |
| Cockpit | 4010 | **4410** |
| RTSP | 8554 | **8654** |
| WHEP | 8889 | **8989** |
| WebRTC media (udp+tcp) | 8189 | **8289** (same inside and outside; set via `MTX_WEBRTCLOCAL*ADDRESS`) |
| MediaMTX API (loopback) | 9997 | **9998** |

Changes to starter files for this: `docker-compose.yml` and `docker-compose.override.yml` (port variables, video env), `.env.example` (documented), and `frontend/vite.config.ts` (the dev server serves `/config.js` from `API_URL`/`WHEP_URL` when set, mirroring the nginx image's entrypoint). Frontend typecheck and tests still pass.

## Architecture as found

```
Browser ──socket.io (auth org-id only)──► backend :4000 ◄──socket.io /sim (shared secret)── simulator (:4100 internal HTTP)
   │                                         │  Express /api (no auth), /dashboard
   └──WHEP POST :8889/<droneId>/whep──► MediaMTX (paths added by backend via :9997 API, ffmpeg loops sample-N.mp4)
```

- **Protocol** (`protocol/src/index.ts`): topics `flytbase/{deviceId}/telemetry/{attr}` plus `devices`. Clients emit `Subscribe {topic}`; the server emits on an event named after the topic and replays the last retained value on subscribe. `alerts` is not retained.
- **Cadence** (tick 500 ms × `SIM_SPEED`): `global_position` and `attitude` every tick (2 Hz); `heartbeat`, `battery`, `flight_status` and dock `dock` every 2nd tick (1 Hz); `alerts` on event; `video` on change. When the sim is stopped nothing is published.
- **Timestamps**: only `global_position.timestamp`, `heartbeat.system_time`/`device_heartbeat_timestamp` and `alerts.timestamp` carry source time. `attitude`, `battery` and `flight_status` have none, so freshness for them must use receipt time.
- **No sequence numbers** on any telemetry. Out-of-order detection must use source timestamps where they exist.
- **Commands**: only `takeoff` and `land`. Drones fly a fixed heading at 10 m/s, 30 m. `land` returns to the dock. Battery warns at 20 % and auto-lands at 5 % (emits `LOW_BATTERY` / `CRITICAL_BATTERY` alerts).
- **Camera**: there is no gimbal or FOV data. Only drone `yaw` exists, so any camera footprint is an approximation from yaw and must be labelled as such.
- **Video**: one MediaMTX path per drone, named after the drone id. `sampleFile()` maps drone-N to sample-((N-1) mod 4 + 1). The `video` topic announces `{enabled, url}`. A `video-freeze` fault deletes the path **without** announcing anything, so the UI must detect the freeze itself.
- **Faults**: `socket-kick`, `socket-refuse`, `socket-delay`, `socket-drop` (never drops `devices`), `sim-offline`, `video-freeze`, `video-stutter`, `video-degrade`, `video-flicker`.
- **Simulator determinism**: seeded RNG (`SIM_SEED=42`) for headings and wind. Fault jitter and drop in the backend use `Math.random()`, so they are not deterministic.

## Extension points we will use

- Backend `publish()` hook: every simulator payload passes through it. This is where we stamp receipt time, keep a server sequence, persist telemetry history and fan out into incident rooms.
- `RetainedStore`: becomes the source for snapshot-plus-delta on reconnect.
- `VideoController.publicUrl()`: protected media will go through a backend WHEP proxy that checks the incident session.
- Simulator `Drone.globalPosition()` etc.: an optional extra-field toggle to test FR-3.3 (dynamic fields).

## Baseline security gaps (to fix for incident participants)

1. `/api/control/*` is unauthenticated, with `CORS *`. Anyone who can reach :4000 can fly drones and inject faults.
2. The browser socket only checks `org-id`, so any client can subscribe to any topic.
3. WHEP on :8889 is public: anyone with the URL can watch.
4. The simulator shared secret defaults to `sim-secret`.

The simulator and control panel will be kept, but control routes will be restricted to the operator (admin token) in non-test deployments.

## Blockers

1. ~~Docker Desktop must be installed~~ **Resolved 2026-12-10**: Colima 0.10.3 (vz, 4 CPU, 8 GB, grpc port forwarder), Docker Engine 29.5.2 aarch64, Compose 5.5.0, buildx 0.39.1. The stale `credsStore: desktop` was removed from `~/.docker/config.json` (backup: `config.json.bak-docker-desktop`). All 4 starter images build for arm64 in 39 s.
2. **Port conflict with another agent.** An Antigravity IDE agent is actively running `~/Desktop/FlytByte` (`npm run dev` plus a SentinelQA mutation suite) on ports 4000/4100/5173/8554/8889/9997. It was stopped once and restarted itself within 2 minutes. Resolved by shifting our host ports (user decision), see Port layout.
