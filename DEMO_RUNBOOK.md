# Demo runbook

Exact commands, run from the repository root (`IncidentSync/`) unless stated. Docker runs on Colima here (`colima start` first). Every command below was run during the final audit.

## 1. The product (your normal stack)

```bash
colima start
docker compose up -d --build
```

- App: http://localhost:4410 · Owner sign-in: http://localhost:4410/owner (key = `OWNER_ACCESS_KEY` in `.env`; view it with `grep OWNER_ACCESS_KEY .env`)
- Starter control panel (take off, faults): http://localhost:4400/dashboard
- Health: `curl -s localhost:4400/api/health`

Stop: `docker compose down` (keeps data) · Reset all data: `docker compose down -v` (deletes incidents).

## 2. The isolated QA stack (SentinelQA and bugs run here, never on your stack)

```bash
docker compose -p aapda-qa --env-file qa.env -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.qa.yml up -d --build
```

App http://localhost:4510, API http://localhost:4500. It must be rebuilt (same command) after code changes.

## 3. Running SentinelQA

```bash
cd sentinelqa
npm install            # first time only
npx playwright install chromium   # first time only
npm run selfcheck      # proves the engine cannot see which bug is active
npm run demo           # fixed 2-scenario demo suite (map truth + video honesty), about 1 minute
npm run smoke          # 6 scenarios
npm run regression     # 14 scenarios, about 7-8 minutes
npm run explore -- --seed 7 --steps 30   # seeded exploration; same seed = same plan
npx tsx src/cli.ts run --suite exploration --replay artifacts/<run>/plan-7.json   # replay a saved plan
npx tsx src/cli.ts run --suite perf      # slow-4G phone join (run against a production build, see §6)
```

Each run prints one line per scenario and writes `sentinelqa/artifacts/<time>-<label>/report.html` (open it in a browser) and `report.json`. Failed attempts keep screenshots and Playwright traces (`npx playwright show-trace <trace.zip>`).

## 4. Switching a bug on and off (for the video)

```bash
sentinelqa/harness/switch.sh drone-coords   # drone position shifted ~110 m on everyone's map
cd sentinelqa && npm run demo && cd ..       # SentinelQA is not told; it reports what is wrong
sentinelqa/harness/switch.sh frozen-live    # frozen video keeps saying LIVE
cd sentinelqa && npm run demo && cd ..
sentinelqa/harness/switch.sh none           # healthy again (always end with this)
```

Bug ids: `dup-participant, premature-delivered, drone-coords, missing-reconnect, cross-incident, guest-after-close, audit-ack-missing, group-leak, priv-escalation, stale-hazard` (backend) and `frozen-live, wrong-video, out-of-order` (frontend). `switch.sh` recreates only the QA backend and frontend and waits until the database, simulator, video and app are all up, plus 8 s for the drones to start sending (measured 11–13 s). It refuses to run (exit 3) while a blind mutation run holds the QA stack lock (`/tmp/aapda-qa-stack.lock`).

Full blind mutation run (every bug, one after another, then the mapping):

```bash
cd sentinelqa && npm run mutation        # about 70 min; locks the QA stack; writes artifacts/mutation-<time>/mutation-report.md
```

## 5. Environment faults (starter control panel or HTTP)

```bash
curl -X POST localhost:4500/api/control/fault -H 'content-type: application/json' -d '{"kind":"video-freeze","deviceId":"drone-1","seconds":20}'
curl -X POST localhost:4500/api/control/fault -H 'content-type: application/json' -d '{"kind":"sim-offline","seconds":15}'
curl -X DELETE localhost:4500/api/control/fault
curl -X POST localhost:4500/api/control/telemetry -H 'content-type: application/json' -d '{"deviceId":"drone-1","attribute":"gas_sensor","fields":{"ch4_ppm":412}}'
curl -X POST localhost:4500/api/control/telemetry -H 'content-type: application/json' -d '{"deviceId":"drone-1","battery":18}'
```

## 6. Production-style check (separate throwaway stack)

```bash
deploy/prodcheck/run.sh up      # production images, NODE_ENV=production, generated key (git-ignored, mode 600), Caddy on https://localhost:4643
deploy/prodcheck/run.sh smoke   # SentinelQA smoke through HTTPS
deploy/prodcheck/run.sh perf    # SQ-15 slow-4G join
deploy/prodcheck/run.sh down
```

Results of the run this was based on are in `TEST_EVIDENCE_SUMMARY.md` §3 (health, blocked control routes, bundle scan for mutation code, headers, slow-4G).

## 7. Suggested live demo flow (about 60 s of the video)

1. Before recording: `sentinelqa/harness/switch.sh drone-coords` (wait for "ready", about 11 s). The demo run itself takes about 46 s. Full timed script: `docs/VIDEO_DEMO_GUIDE.md` §9.
2. Browser: open http://localhost:4510, show the drone on the map (optional).
3. Terminal A: `cd sentinelqa && npm run demo` — SQ-02 fails with "rendered drone-1 position vs simulator truth … errors m: 111, …"; SQ-03 passes (the bug is in positions, not video).
4. Open the printed `report.html`: expected vs observed, screenshot.
5. `cd .. && sentinelqa/harness/switch.sh frozen-live` then `cd sentinelqa && npm run demo` — SQ-03 fails "frozen picture stops being labelled LIVE within the policy limit: expected not LIVE within 4000 ms … observed DISCONNECTED after 5123 ms" (the picture said LIVE for 5.1 s; healthy is about 1.5 s), SQ-02 passes.
6. `cd .. && sentinelqa/harness/switch.sh none`.
