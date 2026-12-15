#!/usr/bin/env bash
# Local production-style check (not a public deployment). Production images, NODE_ENV=production,
# secure cookies, the real deploy/Caddyfile rules served on https://localhost:4643 (Caddy internal CA),
# shifted ports so it never touches the main (4400/4410) or QA (4500/4510) stacks.
#   deploy/prodcheck/run.sh up     build and start, print health
#   deploy/prodcheck/run.sh smoke  run the SentinelQA smoke suite through HTTPS
#   deploy/prodcheck/run.sh perf   run the slow-4G phone join (SQ-15)
#   deploy/prodcheck/run.sh down   stop and delete its data
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(cd ../.. && pwd)
export PRODCHECK_DIR=$(pwd)
ENVF=./prod.env   # generated, git-ignored, mode 600
DC=(docker compose -p aapda-prodcheck --env-file "$ENVF" -f "$ROOT/docker-compose.yml" -f ./overlay.yml)
case "${1:-up}" in
  up)
    if [ ! -f "$ENVF" ]; then
      umask 077
      cat > "$ENVF" <<ENV
NODE_ENV=production
OWNER_ACCESS_KEY=$(openssl rand -hex 16)
BACKEND_HOST_PORT=4600
COCKPIT_HOST_PORT=4610
POSTGRES_HOST_PORT=5633
RTSP_HOST_PORT=8854
WHEP_HOST_PORT=9189
WEBRTC_PORT=8489
MTX_API_HOST_PORT=9996
API_URL=https://localhost:4643
WHEP_URL=https://localhost:4643/whep
APP_ORIGINS=https://localhost:4643
COOKIE_SECURE=true
ENV
    fi
    sed 's/^incident.example.org {/localhost:4643 {\n\ttls internal/' "$ROOT/deploy/Caddyfile" > ./Caddyfile.local
    "${DC[@]}" up -d --build
    curl -sk https://localhost:4643/api/health; echo
    for p in /api/control/state /dashboard /internal/media-auth; do echo "$p -> $(curl -sk -o /dev/null -w '%{http_code}' https://localhost:4643$p)"; done
    ;;
  smoke|perf)
    cd "$ROOT/sentinelqa"
    SQA_BASE_URL=https://localhost:4643 SQA_API_URL=http://localhost:4600 SQA_INSECURE_TLS=1 \
      SQA_OWNER_KEY="$(grep '^OWNER_ACCESS_KEY=' "$ROOT/deploy/prodcheck/prod.env" | cut -d= -f2)" \
      npx tsx src/cli.ts run --suite "$1" --label "prodcheck-$1"
    ;;
  down) "${DC[@]}" down -v ;;
  *) echo "usage: $0 up|smoke|perf|down"; exit 2 ;;
esac
