# Blind mutation results

## How the runs work

- **Harness:** `sentinelqa/harness/mutate.ts` (`npm run mutation`).
- **Environment:** the isolated QA stack (project `aapda-qa`, ports 4500/4510, its own database).
- **For each bug in turn**, the harness:
  - recreates only the QA backend and frontend with `AAPDA_MUTATION=<id>`;
  - confirms the switch took effect (harness side only);
  - runs the unchanged SentinelQA regression suite under an opaque label such as `run-2824d640`, with every `*MUTATION*` variable removed from the engine's environment.
- **Mapping:** label → bug is applied only after each run. `npm run selfcheck` scans the engine and confirms it has no code that reads the mutation switch.
- **Suite:** SQ-12 (2-minute long run) is skipped in mutation runs to save time; no bug targets it.
- **Baseline:** each full run starts with a run with no bug (`(none)`). It must pass completely; any failure there would be a false alarm.

## The 13 injected bugs

| Bug | Layer | What a real user would hit | Requirement |
|---|---|---|---|
| `dup-participant` | backend | Joining twice on a bad signal (retry) creates the same person twice in the roster | FR-1.4 |
| `premature-delivered` | backend | "Delivered" shown before the recipient's phone has the message | FR-4.2, S-6.4.5 |
| `drone-coords` | backend | Drone drawn about 110 m from where it really is, on every screen | FR-2.3 |
| `missing-reconnect` | backend | After a dropped connection, the server's catch-up sends nothing | NFR-8.3b |
| `cross-incident` | backend | A guest's session from one incident can read another incident | FR-1.6, NFR-8.4c |
| `guest-after-close` | backend | Closing the incident does not cut guests off | FR-1.5, NFR-8.4b |
| `audit-ack-missing` | backend | Acknowledgements are not recorded in the event log | NFR-8.5a, S-6.8.2 |
| `group-leak` | backend | Group and direct messages are visible to everyone | NFR-8.4c |
| `priv-escalation` | backend | Any participant can issue orders | NFR-8.4a |
| `stale-hazard` | backend | Map edits are saved but not pushed live to others | FR-2.4, FR-4.3 |
| `frozen-live` | frontend | The video label stays LIVE while the picture is frozen | NFR-8.1b, S-6.6.2 |
| `wrong-video` | frontend | Switching drones changes the label but keeps the previous drone's video | FR-2.3 |
| `out-of-order` | frontend | Late-arriving old positions are drawn, so the drone jumps back in time | NFR-8.1b |

All 13 are inert in production:
- **Backend:** active only when `NODE_ENV` is not `production` *and* `AAPDA_MUTATIONS_ENABLED=1` *and* an id is set.
- **Frontend:** branches are removed from the production build (`import.meta.env.DEV`).
- **Proof:** `backend/tests/mutations.test.ts`, plus a scan of the production bundle (0 mutation strings, see `TEST_EVIDENCE_SUMMARY.md`).

---

## Run 1: blind run on the final product, engine as it was

- **Artifact:** `sentinelqa/artifacts/mutation-2026-12-10T22-03-45-715Z/`. The harness log is `harness.log`; the per-run reports are `artifacts/<time>-run-<label>/report.json`.
- **When:** 2026-12-10 22:03–23:20 UTC.
- **Baseline:** `run-0fa9ebb5`, 14/14 scenarios passed, 98/98 checks, 0 flaky / infra / inconclusive.

The harness's own summary says "Detected 12 of 13 (92 %)". **That overstates it.** `frozen-live` was marked detected only because an unrelated check (the SQ-08 replay slider) failed by one second. That failure is an oracle flaw, not a detection. Judged by the evidence:

| Bug | Result | Caught by | Evidence (expected → observed) |
|---|---|---|---|
| `dup-participant` | **detected** | SQ-01 | roster: 1 "Ravi (crew)" → **2**; snapshot members 3 → **4** |
| `premature-delivered` | **detected** | SQ-04 | receipt while the crew's device was offline: accepted → **delivered** |
| `drone-coords` | **detected** | SQ-02 (and SQ-13) | rendered drone-1 vs simulator, 6 samples within 30 m → errors **111, 111, 111, 111, 111, 111 m** |
| `missing-reconnect` | **survived** | — | see analysis below |
| `cross-incident` | **detected** | SQ-07 | other incident via crew session: 401/403/404 → **200** (incident and messages) |
| `guest-after-close` | **detected** | SQ-07 | guest session after close: 401/403 → **200** |
| `audit-ack-missing` | **detected** | SQ-04, SQ-08 | owner sees ack → **not shown**; record vs ledger: ack by Ravi → **MISSING**; order 0<1<22<**-1**<24 |
| `group-leak` | **detected** | SQ-05 | direct message hidden from Priya → **api RETURNED**; group message → **Priya SEES it** |
| `priv-escalation` | **detected** | SQ-05 | participant issues an order: 403 → **201** |
| `stale-hazard` | **detected** | SQ-06 | edited label on another screen within 15 s → **still the old label** |
| `frozen-live` | **survived** (harness said detected; not counted) | — | SQ-03 freeze check passed: left LIVE after 5.1 s, inside a 20 s limit (healthy app: about 1.5 s) |
| `wrong-video` | **detected** | SQ-03 | stream requested for drone-2 → **0**; drone-2 frozen at source but panel labels **LIVE ×4** |
| `out-of-order` | **detected** | SQ-13 | no jump back > 1.5 s → **10 jumps back (3.0, 3.5, 3.5 s …)** in 167 matched samples |

**Run 1 result: 11 of 13 detected. 2 survived. Baseline clean.**

**False alarms in run 1:** none in the baseline. The SQ-08 replay-slider check failed spuriously in 2 of the 13 bug runs (`priv-escalation` and `frozen-live`): the end was 1 s earlier than expected, with nothing to do with the bug. In `priv-escalation` the real catch was SQ-05 (403 → 201), so that result stands.

### Why the two bugs survived

**`missing-reconnect` survived because the product masks it** (defence in depth, not a test gap in the usual sense):
- With the bug on, the server's catch-up after a reconnect is empty.
- But on reconnect the server also records `member.connected` for that person and pushes it to them.
- The phone sees a sequence gap and reloads the whole snapshot (`frontend/src/aapda/incident-store.ts`, gap → `refresh()`).
- So in SQ-04 the order sent while the crew was offline still arrived, 13 s later, with no manual reload.

A user would only be affected when no later event reaches that phone (for example a second tab of the same person in a quiet incident). In practice the cost is a full snapshot download instead of a small delta.
- **Possible test:** reconnect a second tab of an already-connected person, in an incident with no other activity. It is not added: that is a contrived path, and asserting how recovery happens (delta rather than snapshot) would test the implementation, not the requirement.
- Reported as **survived**.

**`frozen-live` survived because the test's limit was too lenient:**
- The bug forces the label to LIVE only while the WebRTC session is up. With the starter's `video-freeze` fault, MediaMTX ends the session after about 5 s, and the label then goes to DISCONNECTED.
- The check allowed 20 s, so 5.1 s of false "LIVE" passed.
- The written freshness policy (`docs/freshness-policy.md`, which predates this run) says video stops being LIVE when no new frame has arrived for 2 s. The 20 s limit came from nowhere.

### Oracle corrections after run 1 (disclosed, not hidden)

| Check | Before | After | Source of the new expected value | Healthy app, 3 reruns |
|---|---|---|---|---|
| SQ-03 "frozen picture stops being labelled LIVE" | not LIVE within 20 s | not LIVE within **4 s** (policy 2 s + 2 s allowance for the fault reaching MediaMTX, buffered frames, the 1 s freshness clock and polling) | `docs/freshness-policy.md` | 1821, 1536, 1837 ms: pass 3/3 |
| SQ-08 "replay slider … back to the latest moment" | End ≥ the time shown at page load | End = wall-clock now −2 s / +1 s (whole-second label, "now" computed at last render) | Wall clock (test side) | pass 3/3 |

Both changes make the expected value come from an independent written source. The replay check is now *stricter* than before: its lower bound is "now − 2 s" instead of the page-load time. Nothing was loosened. The SQ-03 change was prompted by a surviving bug. That is mutation-guided test improvement, and it is why run 2 below exists, rather than re-labelling run 1.

---

## Run 2: blind run after the oracle corrections

- **Artifact:** `sentinelqa/artifacts/mutation-2026-12-11T06-39-39-771Z/` (`mutation-report.md`, `harness.log`).
- **When:** 2026-12-11 06:39–07:38 UTC (59 min). The QA stack was locked for the whole run (`/tmp/aapda-qa-stack.lock`), and nothing else used it.
- **Engine:** unchanged since run 1 except for the two corrections in the table above. Same opaque labels and scrubbed environment; `npm run selfcheck` ok.
- **Baseline:** `run-1a0ddf96`, 14/14 scenarios, 98/98 checks.
- **All 14 runs:** 0 flaky, 0 infra, 0 inconclusive.

| Bug | Run label | Result | Caught by (on-target check) | Evidence (expected → observed) |
|---|---|---|---|---|
| `dup-participant` | run-41973999 | **detected** | SQ-01 | 1 "Ravi (crew)" → **2**; members 3 → **4** |
| `premature-delivered` | run-0e4e823f | **detected** | SQ-04 | accepted (not delivered) → **delivered** |
| `drone-coords` | run-b46988f3 | **detected** | SQ-02 | within 30 m → **111 m ×6** |
| `missing-reconnect` | run-dcf4f816 | **survived** | — | 14/14, 98/98: the gap reload masks it (see run 1) |
| `cross-incident` | run-da212a50 | **detected** | SQ-07 | 401/403/404 → **200** (incident and messages) |
| `guest-after-close` | run-0e40dd3e | **detected** | SQ-07 | 401/403 → **200** |
| `audit-ack-missing` | run-16b2e045 | **detected** | SQ-04, SQ-08 | ack shown → **not shown**; record ack → **MISSING** |
| `group-leak` | run-9c440e4c | **detected** | SQ-05 | direct message hidden → **API returned it**; group message → **Priya sees it** |
| `priv-escalation` | run-83d562d9 | **detected** | SQ-05 | 403 → **201** |
| `stale-hazard` | run-cb59ce1e | **detected** | SQ-06 | new label within 15 s → **old label** |
| `frozen-live` | run-9734c1d9 | **detected** | SQ-03 | not LIVE within 4000 ms → **DISCONNECTED after 5113 ms** |
| `wrong-video` | run-7c6cb04a | **detected** | SQ-03 | ≥ 1 drone-2 request → **0**; never LIVE → **LIVE ×4** |
| `out-of-order` | run-ddfef0dc | **detected** | SQ-13 | no jump back > 1.5 s → **7 jumps back** (167 samples) |

**Run 2 result: 12 of 13 detected, 1 survived (`missing-reconnect`). Baseline clean.** This time the harness's own count (12 of 13) agrees with the evidence.

**Off-target failures (reported, not counted as detections):**
- `group-leak` also failed SQ-10 "a crew standing still but reporting stays LIVE" (observed DISCONNECTED).
- `out-of-order` also failed SQ-03 "drone-1 video becomes LIVE" (stayed STALE).

Neither failed in the baseline or in the other 11 bug runs, and each bug was also caught by the check written for it. Whether they are side effects of the bug or one-off timing failures was not investigated. The detection does not depend on them.

**`frozen-live` across runs:** caught by its on-target check in run 2 (5113 ms), and in the two separate demo runs (5118 ms and 5123 ms). The healthy app leaves LIVE in 1536–1837 ms.
