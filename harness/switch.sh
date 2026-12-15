#!/bin/sh
# Switch the isolated QA stack to one deliberate bug, or back to healthy. For demos.
#   sentinelqa/harness/switch.sh group-leak     # switch a bug on
#   sentinelqa/harness/switch.sh none           # healthy again
# Run SentinelQA afterwards exactly as usual; it is not told which bug is on.
set -eu
cd "$(dirname "$0")/../.."
ID=${1:?usage: switch.sh <mutation-id|none>}
LOCK=/tmp/aapda-qa-stack.lock
if [ -f "$LOCK" ] && kill -0 "$(cat "$LOCK")" 2>/dev/null; then
  echo "The QA stack is in use by a blind mutation run (pid $(cat "$LOCK")). Switching now would spoil that run; wait for it to finish." >&2
  exit 3
fi
[ "$ID" = none ] && ID=
AAPDA_MUTATION="$ID" docker compose -p aapda-qa --env-file qa.env -f docker-compose.yml -f docker-compose.override.yml -f docker-compose.qa.yml \
  up -d --no-deps --force-recreate backend frontend
printf 'waiting for the QA stack'
# Same readiness as the mutation harness: database, simulator link, video and the app itself.
until H=$(curl -fs http://localhost:4500/api/health) && echo "$H" | grep -q '"database":"up"' && echo "$H" | grep -q '"simulator":"connected"' \
  && echo "$H" | grep -q '"video":"up"' && curl -fs -o /dev/null http://localhost:4510/; do printf .; sleep 2; done
sleep 8 # drones publish and video paths come up
echo " ready (${ID:-no bug})"
