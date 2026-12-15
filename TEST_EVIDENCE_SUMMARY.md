# Test evidence summary

Every number here comes from a run on this machine (MacBook, Docker on Colima, localhost) on 10–11 Dec 2026. Paths are relative to the repository root. Nothing is estimated. Where a run was spoiled or superseded, that is said.

## 1. SentinelQA runs (browser level, the testing system)

| Run | When (UTC) | Result | Artifact |
|---|---|---|---|
| **Final regression, healthy** | 2026-12-11 06:34 | **15/15 scenarios, 103/103 checks**, 0 flaky / infra / inconclusive; coverage requirements 32/32, categories 17/17, moments 34/34; 317 s wall time | `sentinelqa/artifacts/2026-12-11T06-34-17-316Z-final-regression/` |
| Regression before the last audit fixes | 2026-12-10 21:38 | 14/14, 94/94 | `…/2026-12-10T21-38-45-173Z-baseline-v2/` |
| Demo suite, healthy | 2026-12-10 23:20 | 2/2, 11/11, 46 s | `…/2026-12-10T23-20-24-266Z-demo-healthy-final/` |
| Demo suite, bug `drone-coords` on | 2026-12-10 23:21 | SQ-02 **FAIL**: "rendered drone-1 position vs simulator truth (6 samples): expected every sample within 30 m, observed errors m: 111, 111, 111, 111, 111, 111"; SQ-03 pass; 46 s | `…/2026-12-10T23-21-42-142Z-demo-bug-A/` |
| Demo suite, bug `frozen-live` on | 2026-12-11 06:33 | SQ-03 **FAIL**: "frozen picture stops being labelled LIVE within the policy limit: expected not LIVE within 4000 ms, observed DISCONNECTED after 5123 ms"; SQ-02 pass; 43 s | `…/2026-12-11T06-33-05-981Z-demo-bug-B/` |
| Smoke on the QA stack | 2026-12-10 21:54 | 6/6, 42/42 | `…/2026-12-10T21-54-21-450Z-qa-smoke-final/` |
| Smoke through the production-style stack (HTTPS) | 2026-12-10 21:51 | 6/6, 42/42 | `…/2026-12-10T21-51-46-825Z-prodcheck-smoke-2/` |
| Presence / reconnect after the background-tab fix | 2026-12-11 | SQ-01, SQ-04, SQ-10: 3/3, 21/21 | `…/*-presence-fix-check/` |
| Blind mutation runs | see `MUTATION_RESULTS.md` | | `…/mutation-<time>/` |

**Discarded, not counted:**
- A demo run at 2026-12-10 23:22 (`demo-bug-B`, first attempt). The QA stack was switched by another terminal during it.
- Mutation run 2's first attempt (`mutation-2026-12-10T22-57-36-349Z`). Same cause.

Both are explained in `MUTATION_RESULTS.md`; the stack is now locked during blind runs.

## 2. Measured values (final regression unless stated)

| What | Value | Note |
|---|---|---|
| Rendered drone position vs simulator | max error **0 m** (6 samples) | Read back from the map engine's entity position |
| Heading vs simulator | equal (±10° allowed) | |
| Message to another screen | p50 **40 ms**, p95 **60 ms** (12 messages over 2 min) | localhost |
| Map item to another screen | median **280 ms** (5 kinds) | |
| Acknowledgement to the sender's screen | **267 ms** | |
| Frozen video leaves LIVE | **1543 ms** | Policy limit 2 s + 2 s allowance |
| Video back to LIVE after the fault clears | **6683 ms** | |
| Order sent while the crew was offline reaches them after reconnect | **13156 ms** | Socket refused, then reconnect with backoff |
| Drone LIVE again after the simulator returns | **1025 ms** | |
| Join from the link (phone viewport, unthrottled) | median **786 ms** | |
| JS heap growth, 2 minutes of traffic | **0.0 MB** | SQ-12 |
| axe WCAG A/AA serious or critical | **0** on 3 pages | |
| Delay of 3 s → DELAYED | after 2569 ms | SQ-16, audit run `…/2026-12-10T22-02-46-443Z-audit-new-checks/` |
| All telemetry dropped → STALE | after 7917 ms (LIVE → DELAYED → STALE) | same |
| Slow-4G phone (production build, 150 ms, 1.6/0.75 Mbps, 4× CPU): link → live incident | **2611–2968 ms** over 4 runs; **12204 ms before the fix** | SQ-15, `…/*-prodcheck-perf*` |
| Owner's network lost silently → crew sees offline; back after network returns | **84 s**; **3.8 s** | `harness/probe-background-tab.ts`, after the fix in `726d16b` |

## 3. Production-style startup (local, not a public deployment)

Script: `deploy/prodcheck/run.sh up|smoke|perf|down`.
- Production images, `NODE_ENV=production`, `COOKIE_SECURE=true`.
- The repository's own `deploy/Caddyfile` rules, served on https://localhost:4643 with Caddy's internal CA.
- A freshly generated 32-character owner key, kept in a git-ignored file with mode 600.
- Shifted ports.

The script reproduces the commands that were run by hand on 2026-12-10. The results below are from that manual run:

| Check | Result |
|---|---|
| `/api/health` through Caddy | ok, simulator connected |
| `/api/control/state`, `/dashboard`, `/internal/media-auth` through Caddy | **404** (blocked at the proxy) |
| App | 200 |
| Backend `NODE_ENV` | production; `AAPDA_MUTATIONS_ENABLED` unset |
| Mutation code in the production bundle | **0** matches for the mutation ids |
| Headers | HSTS and `X-Content-Type-Options: nosniff` present |
| Short owner key in production | refused: "OWNER_ACCESS_KEY must be set to a strong secret (16+ chars) in production" |
| SentinelQA smoke through HTTPS | 6/6, 42/42 |

## 4. Code-level tests (supporting evidence only; the brief does not count these as the testing system)

| Suite | Result | Command |
|---|---|---|
| Backend integration (real PostgreSQL, real sockets) | see the final line in §6 | `cd backend && npm test` |
| Frontend unit | **59/59** (2026-12-11) | `cd frontend && npx vitest run` |
| SentinelQA blindness self-check | "selfcheck ok: engine has no reference to mutation switches or application source" | `cd sentinelqa && npm run selfcheck` |

## 5. Reproducing

```bash
docker compose -p aapda-qa --env-file qa.env -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.qa.yml up -d --build
sentinelqa/harness/switch.sh none
```

```bash
cd sentinelqa
npm run selfcheck
npm run regression
npm run demo
npm run mutation
```

`npm run mutation` takes about 70 minutes and locks the QA stack. Don't use `switch.sh` while it runs.

## 6. Final code-level test run

_Added when the backend suite has run on the final commit._
