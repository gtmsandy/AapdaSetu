# Video script: 5 minutes, with what to show and where to hover

- **Target:** 4:50. There is about 10 s of spare time; the limit is 5:00.
- **How to read this:** each section is a table with four columns.
  - **Time:** start time of the beat.
  - **Screen:** which window is in front.
  - **Hover / do:** exactly where your mouse goes. Hover slowly; the viewer follows your cursor.
  - **Say:** what to say, in your own words. Don't read it word for word.
- Speaking speed is about 140 words a minute. Each section's words fit its time.

---

## Set up before you press record (about 5 minutes)

**1. Main stack: start an incident and join it.**
- Owner, laptop window: http://localhost:4410/owner. Sign in (`grep OWNER_ACCESS_KEY .env` shows the key) and start an incident called "Ammonia leak, Tank 3" with drones drone-1 and drone-2.
- Copy the invite link. Open it in a second window resized to phone width (about 400 px wide), or use Chrome DevTools device mode. Join as **"Ravi (crew)"** with the role **Firefighter**. Press **Got it — enter live view** to close the catch-up.
- In the owner window, open http://localhost:4400/dashboard and take off **drone-1**, so it moves on the map.

**2. Arrange the windows.**
- Laptop window on the left, about 2/3 of the screen.
- Phone window on the right, about 1/3.
- A terminal hidden behind them, opened in the repository folder.

**3. Open these tabs.**
- `docs/AapdaSetu-design.pdf` (page 1 and page 2).
- The latest regression `sentinelqa/artifacts/<time>-…/report.html`.
- `MUTATION_RESULTS.md` (preview).

**4. Pre-switch the first bug in the QA stack** so you don't wait on camera:
```bash
sentinelqa/harness/switch.sh drone-coords
```
Wait for `ready (drone-coords)`, then warm up once (not on camera):
```bash
cd sentinelqa && npm run demo; cd ..
```

**5. Recording settings.** Turn off notifications and set the zoom so text is readable (browser zoom 110–125 %).

---

## 0:00–0:20 · Intro

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 0:00 | Laptop window, whole workspace | Rest the cursor on the **incident title** in the top bar | "Hi, I'm [your name]. This is AapdaSetu, built on the FlytBase starter kit." |
| 0:07 | same | Sweep slowly left to right: **People** column → **map** → **chat** | "It has two parts. The product is one live incident that a fire crew, the police and the gas company join from a link, with no account and no install. SentinelQA tests it the way those people use it, and catches bugs I injected without being told which one is on." |

## 0:20–1:00 · The app and several people

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 0:20 | Laptop | Hover the **invite link box** in the People column, then **Copy link** | "The owner shares one link. Anyone it reaches types a name and a role, and they're in." |
| 0:26 | Laptop | Hover **Ravi (crew)** in the roster, then the **Online** dot | "Ravi joined from a phone. The roster shows who's here and who's connected. If he taps Join twice on a bad signal, he's still counted once." |
| 0:33 | Laptop | In the message box choose **Order**, audience **Ravi**, type "Pull back to gate 2", press Send. Hover the **receipt** under the message. | "I send Ravi an order. The receipt says accepted…" |
| 0:40 | Phone | Hover the **ORDER banner**, then click **Acknowledge** | "…delivered only when his phone actually has it, and acknowledged only when he presses the button." |
| 0:45 | Laptop | Hover the receipt again, now **acknowledged** | "Nothing is marked done early." |
| 0:48 | Laptop | Click **Add to the map** → hazard, then drop it near the drone. Then hover the **phone's map tab** where it appears. | "A hazard I mark appears on everyone's map within a fraction of a second." |
| 0:54 | Laptop | Hover a **LIVE pill** in the drone panel (Battery row), then the **video's** pill | "And every value carries its own freshness. A frozen picture or a silent crew member never looks live." |

## 1:00–1:40 · Architecture

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 1:00 | Design PDF page 1, section 2 | Hover the **architecture box** top line (browser → Caddy) | "Under the hood: a React app, one Node backend with socket.io, Postgres, and the starter's own simulator and video server, all reused." |
| 1:10 | same | Hover the **Actions** bullet ("one transaction…") | "The key decision is one ordered event log per incident. Every change gets the next sequence number in the same database transaction. Live updates, reconnect catch-up, the timeline and the audit all read that one order, so they can't disagree." |
| 1:22 | same | Hover the **Telemetry** bullet | "Freshness is worked out per value every second: LIVE, DELAYED, STALE, DISCONNECTED or UNAVAILABLE. Video is live only while decoded frames keep moving." |
| 1:31 | same | Hover the **Simplifications** paragraph (section 5) | "I kept it simple on purpose: name-only join with a 256-bit link, one owner key, a single backend, and no video recording." |

## 1:40–2:15 · Directing Claude

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 1:40 | Design PDF page 1, section 4 | Hover **Contract first** | "I didn't hand Claude the whole problem. First it audited the starter and turned the requirements into a matrix with stable IDs: twenty functional requirements and thirty-four moments." |
| 1:50 | same | Hover **Phases with exit criteria** | "Then we built in phases. Each phase ended with tests, a real browser run, and a note of what was proven and what wasn't." |
| 1:58 | same | Hover **Standing rules** | "The rules: never fake a result, never loosen a check to make it pass, and ask before anything destructive or public." |
| 2:04 | same | Hover **Reviewing, not accepting** | "I reviewed what came back. Claude's first telemetry design quietly dropped two of every three readings. In the final audit, SentinelQA itself caught two real problems: the catch-up was invisible on phones, and a phone on a slow network needed twelve seconds to get in. It's now under three." |

## 2:15–3:10 · Testing

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 2:15 | Design PDF page 2, section 6 | Hover the **actors** line | "SentinelQA drives the real app in real browsers. Each person is a separate browser: the owner on a laptop, a crew member on a phone, a pilot, a late joiner, a reviewer." |
| 2:25 | Section 7 table | Hover the **Map** row | "The hard part is deciding what's correct without asking the app. For the map, I read the drone's rendered position back from the map engine and compare it in metres with the simulator's own state." |
| 2:36 | same | Hover the **Video** row | "For video, I freeze one drone's feed at the source. If that drone's panel still says LIVE, it's lying, or it's showing another drone. I also check which stream the browser actually asked for." |
| 2:46 | same | Hover the **Freshness** row | "For freshness, I cause each state on purpose: a three-second delay must show DELAYED, silence must show STALE, a dead simulator DISCONNECTED." |
| 2:54 | same | Hover the **History** row | "For history, the test keeps its own ledger of who did what, and the record must match it." |
| 3:00 | report.html | Hover the **summary tiles**, then one **expected / observed** row | "Every check stores expected against observed. There's no AI model at test time, so it's cheap and repeatable. A seeded explorer adds random but replayable action sequences." |

## 3:10–4:10 · Live bug activation and detection (about 1 minute)

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 3:10 | Terminal | Point at the previous command `switch.sh drone-coords` in the history | "Before recording I switched on one bug in a separate test copy of the app. SentinelQA isn't told which one. A self-check proves its code never reads the switch." |
| 3:18 | Terminal | Run: `cd sentinelqa && npm run demo` | "Now I run the two-scenario demo suite." |
| 3:20 | Terminal (it runs about 45 s; keep talking) | Hover the scenario lines as they appear | "It opens an incident, people join, the drone takes off, and it compares what's on the pilot's map with the simulator, six times. Then it tests video honesty." |
| 3:35 | Terminal | Hover the **FAIL SQ-02** line and the **"errors m: …"** text | "Here it is. The map draws the drone about a hundred metres from where it really is. A pilot would send crews to the wrong place." |
| 3:45 | Terminal | Hover **PASS SQ-03** | "The video scenario still passes, because the bug isn't there. No false alarm." |
| 3:50 | Browser | Open the printed **report.html** link and hover the failed check's **expected vs observed**, then the **screenshot** | "The report shows what was expected, what was observed, and a screenshot from that person's screen." |
| 4:00 | MUTATION_RESULTS.md | Hover the **summary line** | "Across all thirteen bugs, the full run caught {{DETECTION}}. I'll run the second bug, frozen video, right after recording, or show its row here." |
| 4:08 | Terminal | Run: `cd .. && sentinelqa/harness/switch.sh none` | — |

> If you have time and want a second live bug instead of the table row, use `sentinelqa/harness/switch.sh frozen-live` before recording, then show `FAIL SQ-03 … frozen picture stops being labelled LIVE … still LIVE`. Switching takes about 30 s, so don't do it on camera.

## 4:10–4:50 · Results and limits

| Time | Screen | Hover / do | Say |
|---|---|---|---|
| 4:10 | report.html of the final regression | Hover the **coverage line** | "With no bug switched on, the full suite passes: {{BASELINE}}. All twenty functional requirements, all thirty-four moments and all seventeen test categories ran." |
| 4:20 | Design PDF page 2, section 11 | Hover **No retrying away defects** | "Flakiness is handled honestly. Waits are bounded, a failed check is never retried away, and infrastructure problems are reported separately from app bugs." |
| 4:28 | Section 13 | Hover **Limitations** | "The limits: I didn't run a study with real responders, so two success measures are unverified. Slow-network timing is emulated in Chromium, and video identity is checked by stream and source faults, not image content." |
| 4:40 | Section 14 | Hover **With two more weeks** | "Next, I'd add video fingerprints, many simulated phones on bad networks, and an AI explorer whose findings must still pass the same checks. Thanks for watching." |
| 4:50 | — | Stop recording | — |

---

### If something goes wrong on camera

- **The demo run is slow or shows `infra`:** say "the stack is still warming up", cut to `MUTATION_RESULTS.md`, and show the recorded `drone-coords` row with its evidence.
- **The phone banner doesn't appear:** click the phone's **Chat** tab (bottom bar). Alerts and orders are pinned there.
