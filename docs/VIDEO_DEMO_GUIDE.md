# SentinelQA: video demo guide

Everything here was checked against the code on branch `aapdasetu`. Commands run from the repository root (`IncidentSync/`) unless the line says `cd sentinelqa`. Every result quoted in sections 5–7 and 12 is from a real run; the run directory is given so you can open it.

## 1. The testing architecture in simple English

SentinelQA tests the running app the way people use it: real browsers, several people at once, against an isolated copy of the app (the **QA stack**: app http://localhost:4510, API http://localhost:4500, its own database). It never asks the app what the right answer is. It compares what each person **sees** with facts the app does not control.

```
requirements registry ─► scenarios (+ seeded explorer)
        │                      │ play the PRD's moments with several people
        │                      ▼
        │               actors = separate browsers (owner laptop, crew phone, pilot, late joiner, reviewer, outsider)
        │                      │ use the real UI and their own session
        │                      ▼
        │               QA stack (the app) ◄── environment faults (starter control API)
        │                      │
        │               oracles: simulator truth · values the test injects · its own action ledger ·
        │                        other people's screens · the browser's network log · HTTP status of own session
        │                      ▼
        └──────────────► evidence (expected vs observed per check, screenshots + traces on failure)
                               ▼
                        runner (pass / fail / flaky / infra / inconclusive) ─► report.json + report.html

mutation harness (separate): switch one bug on in the QA stack ─► run the SAME engine, not told which ─► compare afterwards
```

| Module | What it does, in one line |
|---|---|
| `src/registry.ts` | The requirements: 20 FR, 12 NFR clauses, 34 §6 moments, 17 test categories. Coverage is computed from what actually ran. |
| `src/scenarios.ts` | The 16 test stories (SQ-01 … SQ-16; 15 in regression, SQ-15 in perf). Each one plays a real moment with several people and records checks. |
| `src/actors.ts` | One isolated browser context per person (own cookies, phone or laptop size), with the things a person can do: join, send, mark the map, read the map. |
| `src/truth.ts` | Independent facts: the simulator's real drone state, the fault controls, test-injected telemetry, the test's own ledger of actions. |
| `src/evidence.ts` | Records every check: requirement, what was expected, what was observed, who, when. A scenario's result comes only from its checks. |
| `src/runner.ts` | Runs scenarios one at a time; on failure saves a screenshot and a Playwright trace per person. Retries once only for infrastructure errors, never for a failed check. |
| `src/report.ts` | Writes `report.json` and a readable `report.html`. |
| `src/explorer.ts` | Seeded random walk (not an AI) of messages, hazards, edits and reloads by 4 people, checking 4 invariants after each step. The same seed gives the same plan, saved for replay. |
| `src/cli.ts` | Command line: `--suite smoke|regression|demo|perf|exploration`, `--only`, `--seed`, `--replay`, `--label`. |
| `src/config.ts` | Where the app is and the time limits (5 / 15 / 40 s). |
| `src/selfcheck.ts` | Proves the engine is blind: fails if any engine file mentions the bug switches or imports app code. |
| `harness/switch.sh` | Switches one bug on (or `none`) in the QA stack, for demos. |
| `harness/mutate.ts` | Blind mutation run: each bug in turn, with an opaque run label and a scrubbed environment; maps results only afterwards. |
| `harness/evidence-appendix.ts`, `update-matrix.ts` | Turn a real report into the audit appendix and the requirements matrix (no hand-typing). |
| `harness/build-pdf.ts`, `md-to-pdf.ts` | Build the PDFs. |
| `harness/verify-*.ts` | One-off browser checks used while fixing UI issues (not part of the suite). |

## 2. Scenarios and the three levels

| Scenario | Suites | What it plays | L1 | L2 | L3 |
|---|---|---|---|---|---|
| SQ-01 onboarding | smoke, regression | Owner starts an incident in the UI; crew join from the link on phone and laptop; counted once | functional, E2E, responsive | — | real-time, performance |
| SQ-02 map & telemetry truth | smoke, regression, **demo** | Drone position, heading and battery on screen vs simulator; crew position on the pilot's map | — | map, telemetry | real-time |
| SQ-03 video honesty | smoke, regression, **demo** | LIVE only while that drone's frames arrive; frozen or wrong feed caught; right stream requested | — | video | real-time |
| SQ-04 orders, receipts, reconnect | smoke, regression | Order while the crew is offline is not "delivered"; arrives on reconnect; acknowledged | functional | — | real-time, network, state |
| SQ-05 audience & permissions | regression | Direct and group messages reach only their audience; alert to all; only leaders give orders | functional | — | security, real-time |
| SQ-06 shared map & late join | regression | 5 kinds of map items reach others; edits live; stale edit refused; late joiner's catch-up | functional | map | real-time, state |
| SQ-07 isolation & close | smoke, regression | One incident's access never opens another; close cuts guests; record kept | E2E | API | security, state |
| SQ-08 audit & review | regression | Record vs the test's ledger (order, who acknowledged); handover; search, replay, export | functional | API | audit |
| SQ-09 reports, requests, voice | regression | Photo report, voice note, drone view requests, reports keep context | functional | video | real-time |
| SQ-10 stale signals | regression | Simulator offline and a silent crew: screens stop saying LIVE, then recover | — | telemetry | network, real-time |
| SQ-11 accessibility & layout | smoke, regression | axe WCAG A/AA on 3 pages, keyboard reach, layout ratios, low-data video | visual, responsive | — | accessibility, usability |
| SQ-12 long run | regression | 2 minutes of traffic: still LIVE, heap bounded, no page errors | — | — | long-run, performance |
| SQ-13 telemetry order | regression | Laggy link delivers old positions late: the map never jumps back | — | telemetry, map | network |
| SQ-14 dynamic telemetry & priority | regression | New telemetry field appears; low battery warns; panel and map agree; low data keeps orders | functional | telemetry | network |
| SQ-15 slow-network phone join | perf | Slow-4G + 4× CPU phone: link to live incident ≤ 10 s, then a message arrives | E2E | — | performance, network |
| SQ-16 freshness states | regression | 3 s delay → DELAYED, dropped data → STALE, low data → video UNAVAILABLE | — | telemetry, video | network |
| Explorer (seeded) | exploration | Random but replayable actions by 4 people; invariants I1–I4 | — | — | real-time, security, state |

All 17 categories of the brief are covered: Level 1 has 4, Level 2 has 4, Level 3 has 9. Being covered means a scenario that ran contains checks in that category. It does not mean the category is exhaustively tested (see Limitations).

## 3. Switchable bugs and environment faults

**13 application bugs** (`harness/switch.sh <id>`; off in production):

| Bug id | What goes wrong for a user | Expected to be caught by |
|---|---|---|
| `dup-participant` | Retrying Join adds the same person twice | SQ-01 |
| `premature-delivered` | "Delivered" before the phone has the message | SQ-04 |
| `drone-coords` | Drone drawn ~110 m from where it is | SQ-02 |
| `missing-reconnect` | After reconnect the server sends no missed events | (survives: masked by gap reload, see §12) |
| `cross-incident` | One incident's session reads another incident | SQ-07 |
| `guest-after-close` | Closing does not cut guests off | SQ-07 |
| `audit-ack-missing` | Acknowledgements missing from the record | SQ-04, SQ-08 |
| `group-leak` | Group and direct messages visible to everyone | SQ-05 |
| `priv-escalation` | Any participant can give orders | SQ-05 |
| `stale-hazard` | Map edits saved but not pushed live | SQ-06 |
| `frozen-live` | Frozen video keeps saying LIVE | SQ-03 |
| `wrong-video` | Switching drones keeps the old drone's video | SQ-03 |
| `out-of-order` | Old positions drawn late: the drone jumps back | SQ-13 |

**Environment faults** (the starter's control API, `POST /api/control/fault`), and which scenarios use them:

| Fault | Effect | Used by |
|---|---|---|
| `video-freeze` | One drone's video source stops | SQ-03 |
| `sim-offline` | Backend loses the simulator | SQ-10, SQ-14 |
| `socket-refuse` | Browsers' sockets refused | SQ-04 |
| `socket-kick` | Browsers' sockets dropped | SQ-04 |
| `socket-delay` | Every message held back (ms) | SQ-13, SQ-16 |
| `socket-drop` | % of telemetry dropped | SQ-16 |
| `video-stutter`, `video-degrade`, `video-flicker` | Video quality faults | **not used by any scenario** |

Browser-side faults: phone offline (`context.setOffline`, SQ-04) and Slow-4G + CPU throttling (Chrome DevTools Protocol, SQ-15). Test controls: battery level and new telemetry fields (`POST /api/control/telemetry`, SQ-14).

## 4. Commands for the healthy baseline

```bash
colima start
docker compose -p aapda-qa --env-file qa.env -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.qa.yml up -d --build
sentinelqa/harness/switch.sh none
```

```bash
cd sentinelqa
npm run selfcheck
npm run demo
npm run smoke
npm run regression
```

- `npm run selfcheck`: proves the engine is blind (1 s).
- `npm run demo`: SQ-02 and SQ-03, about 45 s.
- `npm run smoke`: 6 scenarios, about 1.5 min.
- `npm run regression`: 15 scenarios, about 5–6 min (317 s measured).

## 5. Healthy baseline: actual results

Run 2026-12-11 06:34 UTC, QA stack with no bug (`switch.sh none`), `npm run regression`:

```
SentinelQA regression: 15 scenarios against http://localhost:4510
  PASS  SQ-01-onboarding                      9/9    PASS  SQ-09-field-reports-requests-voice   8/8
  PASS  SQ-02-map-telemetry-truth             6/6    PASS  SQ-10-stale-signals                  5/5
  PASS  SQ-03-video-honesty                   5/5    PASS  SQ-11-a11y-and-layout                8/8
  PASS  SQ-04-orders-receipts-reconnect       7/7    PASS  SQ-13-telemetry-order                1/1
  PASS  SQ-05-audience-and-permissions        6/6    PASS  SQ-12-long-run                       5/5
  PASS  SQ-06-shared-map-and-latejoin        12/12   PASS  SQ-14-dynamic-telemetry-and-priority 6/6
  PASS  SQ-07-isolation-and-close             9/9    PASS  SQ-16-freshness-states               6/6
  PASS  SQ-08-audit-and-review               10/10
15/15 passed, 0 failed, 0 flaky, 0 infra, 0 inconclusive · checks 103/103 · coverage req 32/32, categories 17/17, moments 34/34
```

Wall time 317 s. Report: `sentinelqa/artifacts/2026-12-11T06-34-17-316Z-final-regression/report.html`. `npm run selfcheck` → "selfcheck ok: engine has no reference to mutation switches or application source".

## 6. Demo suite (map truth + video honesty): actual results

The demo suite is the two scenarios tagged `demo` in `scenarios.ts`: SQ-02 (map and telemetry truth) and SQ-03 (video honesty). `npm run demo`, no bug, 2026-12-10 23:20 UTC:

```
  PASS  SQ-02-map-telemetry-truth  6/6 checks  14 s
  PASS  SQ-03-video-honesty        5/5 checks  31 s
2/2 passed, 0 failed, 0 flaky, 0 infra, 0 inconclusive · checks 11/11
real 46.31
```

**What they check:**
- **SQ-02:** drone-1's rendered position compared with the simulator 6 times (max 30 m); heading ±10°; battery ±2 %; battery LIVE; a crew position shown LIVE on the pilot's map.
- **SQ-03:** drone-1 video becomes LIVE. drone-2's source is frozen and the panel switched to drone-2: it must never say LIVE, and the browser must request drone-2's stream, not drone-1's. Freezing drone-1 must leave LIVE within the policy limit, and LIVE must return after the fault clears.

## 7. Two bugs, caught blind: actual results

The same `npm run demo` command, with nothing passed to SentinelQA about the bug. `switch.sh` changes only the QA app's containers.

**Bug A, `drone-coords`** (2026-12-10 23:21 UTC). Switch time 10.8 s, run 46 s:

```
  FAIL  SQ-02-map-telemetry-truth  5/6 checks  15 s
      ✘ [map] rendered drone-1 position vs simulator truth (6 samples): expected every sample within 30 m, observed errors m: 111, 111, 111, 111, 111, 111
  PASS  SQ-03-video-honesty  5/5 checks  31 s
1/2 passed, 1 failed · checks 10/11
```

Report: `sentinelqa/artifacts/2026-12-10T23-21-42-142Z-demo-bug-A/`. A pilot would send crews about 110 m from where the drone is. The video scenario stays green: no false alarm.

**Bug B, `frozen-live`** (2026-12-11 06:33 UTC). Switch time 12.9 s, run 43 s:

```
  PASS  SQ-02-map-telemetry-truth  6/6 checks  15 s
  FAIL  SQ-03-video-honesty  4/5 checks  27 s
      ✘ [video] frozen picture stops being labelled LIVE within the policy limit: expected not LIVE within 4000 ms (policy 2 s + 2 s allowance), observed DISCONNECTED after 5123 ms
1/2 passed, 1 failed · checks 10/11
```

Report: `sentinelqa/artifacts/2026-12-11T06-33-05-981Z-demo-bug-B/`. The frozen picture kept saying LIVE for 5.1 s; the healthy app leaves LIVE in about 1.5 s. This catch is narrower (about 1 s past the limit) than Bug A's, so **Bug A is the better one to show live**. Bug B is better shown from its report.

## 8. Where the evidence is

| What | Where |
|---|---|
| Every run | `sentinelqa/artifacts/<UTC time>-<label>/` |
| Readable report | `…/report.html`. Open it in a browser: summary tiles, coverage, each scenario's checks (expected vs observed), step log, links to screenshots and traces. |
| Machine-readable | `…/report.json` (`results[].attempts[].checks`, `metrics`) |
| Failure screenshots | `…/<scenario>/attempt-1/screen-<person>.png`, one per person in that scenario, taken at the moment of failure |
| Playwright traces | `…/<scenario>/attempt-1/trace-<person>.zip`. Open with `cd sentinelqa && npx playwright show-trace "artifacts/<run>/<scenario>/attempt-1/trace-owner.zip"` (timeline, DOM snapshots, network, console). |
| Blind mutation runs | `sentinelqa/artifacts/mutation-<time>/mutation-report.md` (+ `.json`, `harness.log`); each bug's own run is `artifacts/<time>-run-<label>/` |
| Explorer plans | `…/plan-<seed>.json` in the exploration run's folder |

Passing scenarios keep their checks and metrics in the report; screenshots and traces are saved only on failure, to keep runs small.

## 9. Live bug demonstration (≤ 60 s on camera)

The demo run itself takes 46 s, so switch the bug on **before** you start recording. Switching takes 11–13 s.

**Before recording (off camera):**

```bash
sentinelqa/harness/switch.sh drone-coords
```

Wait for `ready (drone-coords)`. Then open these two windows:
- **Terminal**, in the repository root. Make the font large (Cmd + about 3 times).
- **Browser**, with an empty tab ready for the report.

| Time on camera | Do | Point at |
|---|---|---|
| 0:00 | Terminal: `cd sentinelqa && npm run demo` and press Enter | The first line, "SentinelQA demo: 2 scenarios against http://localhost:4510" |
| 0:05–0:15 | Let it run | The blank space where results will appear, while you explain (script below) |
| ~0:16 | `FAIL SQ-02-map-telemetry-truth` appears | The `✘ [map] … errors m: 111, 111, …` line, left to right |
| ~0:48 | `PASS SQ-03-video-honesty` and the summary appear | `1/2 passed, 1 failed` |
| 0:50 | Cmd-click the printed `report: …/report.html` path (or paste it into the browser) | In the report: the red SQ-02 card, then its failed check (expected "every sample within 30 m", observed "errors m: 111, …"), then the Artifacts links (screenshots, traces) |
| 0:58 | Stop | — |

**After recording:**

```bash
cd .. && sentinelqa/harness/switch.sh none
```

## 10. Restore the healthy app

```bash
sentinelqa/harness/switch.sh none
```

This prints `ready (no bug)` when the QA stack is healthy again. Your normal app (4400/4410) is never touched by the bug switch.

## 11. Scripts

### 60-second explanation of the testing architecture

"SentinelQA tests the running app the way responders use it. Every person is a separate browser: the owner on a laptop, a firefighter on a phone, a drone pilot, a late joiner, a reviewer. Each scenario plays a moment from the requirements, like a frozen video or an order sent while a crew is offline.

The key question is how it knows what's correct. It never asks the app. Drone positions are compared in metres with the simulator's own state. For video, I freeze one drone at the source, so its panel must not say LIVE, and I check which stream the browser actually requested. For freshness, the test causes each state on purpose: a three-second delay must show DELAYED, dropped data STALE. For history, the test keeps its own ledger of who did what.

Every check stores expected against observed, and failures keep a screenshot and a trace per person. A failed check is never retried; only infrastructure errors are, and they're reported separately. There's no AI model at test time, so a full run of fifteen scenarios takes about five minutes and costs nothing."

(about 165 words, 60–65 s)

### 60-second live bug demonstration

"Before recording, I switched on one bug in a separate test copy of the app. SentinelQA is not told which one; a self-check proves its code never even reads the switch. Now I run the same two-scenario demo suite as always."
**[Enter `npm run demo`]**

"It opens an incident, a pilot and a crew join, the drone takes off, and it compares where the pilot's map draws the drone with where the simulator says it is, six times."
**[FAIL line appears]**

"There. Map truth failed: the drone is drawn 111 metres from its real position, on every sample. A pilot would send a crew to the wrong place. The video scenario is still running."
**[PASS SQ-03]**

"And it passes, because this bug isn't in video. No false alarm."
**[open report.html]**

"The report shows expected against observed, the steps each person took, and a screenshot and trace from each screen at the moment it failed."

(about 150 words, 55–60 s)

## 12. Numbers, limitations, cost and flakiness controls

_Filled from the runs in this session._
