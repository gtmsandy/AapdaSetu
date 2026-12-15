# Deployment runbook

AapdaSetu is a Docker Compose stack: Postgres, backend (Node), simulator, MediaMTX (video), frontend (static
nginx build), and in production a Caddy HTTPS proxy. No paid service is needed.

## 1. Run it locally

```bash
cp .env.example .env            # set OWNER_ACCESS_KEY
docker compose up -d --build    # dev servers with hot reload (uses docker-compose.override.yml)
```

Open the cockpit port from `.env` (default http://localhost:4010; this machine uses 4410). Sign in on `/owner`
with the owner key, create an incident, share the invite link.

Production-style locally (static build, no dev server, no override):

```bash
docker compose -f docker-compose.yml up -d --build
```

## 2. Hosting: what fits

The app needs long-lived WebSockets, a Postgres database, persistent disk for attachments, and **UDP port 8189**
for WebRTC video. That rules out static hosts and serverless platforms. Free options that fit:

| Option | Fits? | Notes |
|---|---|---|
| Oracle Cloud "Always Free" ARM VM (4 cores, 24 GB) | **Yes** | Full Docker host, open UDP in the security list. Needs a card for identity check; no charge on Always Free shapes. |
| Any spare Linux machine / on-prem server at the site | **Yes** | Best for an incident command post; works offline on a LAN (map tiles need internet or a local tile cache). |
| Tunnel from a laptop (Cloudflare Tunnel, ngrok free) | **Partly** | HTTP + WebSockets work; **WebRTC UDP video does not** pass through. Good for a demo of everything except live video. |
| Render / Railway / Fly free tiers, Vercel, Netlify | **No** | No UDP, sleeping instances, or no Docker Compose. |

Deploying publicly is a decision for the owner of this repository; it has **not** been done from this repo.

## 3. Deploy on a Linux VM

```bash
# on the server, as a user in the docker group
git clone <repo> aapdasetu && cd aapdasetu && git checkout aapdasetu
cp deploy/prod.env.example deploy/prod.env
#   fill in OWNER_ACCESS_KEY, POSTGRES_PASSWORD, SIM_SHARED_SECRET  (openssl rand -base64 32)
#   replace incident.example.org in deploy/prod.env and deploy/Caddyfile with your domain
#   MediaMTX must advertise the public IP for video:
echo "PUBLIC_IP=<public-ip>" >> deploy/prod.env
docker compose --env-file deploy/prod.env -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d --build
```

Firewall: open TCP 80, 443 and UDP+TCP 8189. Nothing else.

Never include `docker-compose.override.yml` (dev servers) or `docker-compose.qa.yml` (deliberate test bugs) in production.

## 4. Check it is healthy

```bash
curl -s https://<domain>/api/health        # {"status":"ok","database":"up","simulator":"connected","video":"up"}
curl -s -o /dev/null -w '%{http_code}\n' https://<domain>/api/control/state   # must be 404 (blocked at the proxy)
docker compose ps                          # backend and postgres "healthy"
```

Then run the SentinelQA smoke suite against a **staging** copy (never against a live incident):

```bash
cd sentinelqa && SQA_BASE_URL=https://staging.<domain> SQA_API_URL=https://staging.<domain> SQA_OWNER_KEY=<staging key> npm run smoke
```

The smoke suite uses the simulator's control API for environment faults, so run it against a stack where that API
is reachable (the QA stack, or staging without the proxy block).

## 5. Backup, restore, rollback

```bash
deploy/backup.sh  --env-file deploy/prod.env -f docker-compose.yml -f deploy/docker-compose.prod.yml   # db.dump + attachments.tar + SHA256SUMS
deploy/restore.sh ./backups/<timestamp> --env-file deploy/prod.env -f docker-compose.yml -f deploy/docker-compose.prod.yml
```

- During an active incident, back up hourly (cron). Keep backups off the server.
- Closed incidents are read-only in the database (triggers); restore is the only way to "undo", and it replaces
  everything, so restore into a separate stack first if you only need to read an old record.
- **Rollback of a release:** `git checkout <previous tag>` and re-run the `up -d --build` command. Database
  migrations are additive (new tables/columns), so the previous backend runs against the newer schema. If a release
  ever needs a destructive migration, take a backup first and roll back by restoring it.
- **Rotate the owner key:** change `OWNER_ACCESS_KEY`, `up -d backend`. Operator cookies signed with the old key stop working.

## 6. Limits to state honestly

- One backend instance (in-memory rate limits and socket fan-out). Enough for an incident of a few hundred people
  on one VM; not load-tested beyond the localhost long-run scenario.
- No TURN server: video may fail for phones behind strict NAT. Everything else still works.
- Drones and video come from the starter's simulator. Connecting real FlytBase docks replaces the simulator
  container; the backend's telemetry contract is unchanged.
