#!/bin/sh
# Restore a backup made by backup.sh into a STOPPED-traffic stack. Destroys current data.
#   deploy/restore.sh ./backups/20261210T120000Z [compose args...]
set -eu
SRC=$1; shift
( cd "$SRC" && shasum -a 256 -c SHA256SUMS )
docker compose "$@" stop backend
docker compose "$@" exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < "$SRC/db.dump"
docker compose "$@" run --rm -T --no-deps --entrypoint sh backend -c 'rm -rf /data/attachments/* && tar -C /data -xf -' < "$SRC/attachments.tar"
docker compose "$@" start backend
echo "restored from $SRC"
