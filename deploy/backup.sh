#!/bin/sh
# Backup: database dump + attachments, timestamped. Run from the repo root (cron: hourly during an incident).
#   deploy/backup.sh [compose args...]     e.g. deploy/backup.sh -f docker-compose.yml -f deploy/docker-compose.prod.yml
set -eu
TS=$(date -u +%Y%m%dT%H%M%SZ)
OUT=${BACKUP_DIR:-./backups}/$TS
mkdir -p "$OUT"
docker compose "$@" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$OUT/db.dump"
docker compose "$@" exec -T backend tar -C /data -cf - attachments > "$OUT/attachments.tar"
( cd "$OUT" && shasum -a 256 db.dump attachments.tar > SHA256SUMS )
echo "backup written to $OUT"
