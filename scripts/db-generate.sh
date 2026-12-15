#!/bin/sh
# drizzle-kit is hoisted to the root node_modules but npm keeps drizzle-orm nested in
# backend/node_modules, and the kit loads it with ESM import() (ignores NODE_PATH).
# Expose the backend copy to the kit for the duration of generation only.
set -e
cd "$(dirname "$0")/.."
ROOT_LINK=../node_modules/drizzle-orm
created=0
if [ ! -e "$ROOT_LINK" ] && [ -d node_modules/drizzle-orm ]; then
  ln -s ../backend/node_modules/drizzle-orm "$ROOT_LINK"; created=1
fi
trap '[ "$created" = 1 ] && rm -f "$ROOT_LINK"' EXIT
npx drizzle-kit generate "$@"
