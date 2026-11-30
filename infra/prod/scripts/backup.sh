#!/usr/bin/env bash
# PostgreSQL backup -> local file + off-site copy (Cloudflare R2 or any S3) (Deployment §7).
# Runs before every production deploy (deploy.sh) and daily from cron:
#   15 3 * * * /opt/wrm/water-refill-machine/infra/prod/scripts/backup.sh >> /opt/wrm/backups/backup.log 2>&1
# Off-site retention: set a lifecycle rule on the bucket (e.g. delete after BACKUP_KEEP_DAYS days).
set -euo pipefail
cd "$(dirname "$0")/.."                       # infra/prod
env_get() { grep -m1 "^$1=" .env | cut -d= -f2- || true; }   # no `source`: URLs contain '&'

DB_URL="$(env_get DIRECT_DATABASE_URL)"; DB_URL="${DB_URL:-$(env_get DATABASE_URL)}"
DB_URL="${DB_URL%%\?*}"                       # pg_dump does not accept Prisma's ?connection_limit=...
[ -n "$DB_URL" ] || { echo "DIRECT_DATABASE_URL / DATABASE_URL missing in .env"; exit 1; }
SSLMODE="$(env_get DIRECT_DATABASE_URL | grep -o 'sslmode=[a-z-]*' || true)"
[ -n "$SSLMODE" ] && DB_URL="$DB_URL?$SSLMODE"

BACKUP_DIR="${BACKUP_DIR:-/opt/wrm/backups}"
KEEP_DAYS="$(env_get BACKUP_KEEP_DAYS)"; KEEP_DAYS="${KEEP_DAYS:-30}"
mkdir -p "$BACKUP_DIR"
name="wrm-$(date -u +%Y%m%d-%H%M%S).dump"

# pg_dump in a container on the compose network (reaches the local-db "postgres" or a managed DB)
docker run --rm --network wrm_internal -e DB_URL="$DB_URL" postgres:16-alpine \
  sh -c 'pg_dump "$DB_URL" -Fc' > "$BACKUP_DIR/$name"
[ -s "$BACKUP_DIR/$name" ] || { echo "Backup is empty: $name"; rm -f "$BACKUP_DIR/$name"; exit 1; }
find "$BACKUP_DIR" -name 'wrm-*.dump' -mtime +"$KEEP_DAYS" -delete

BUCKET="$(env_get BACKUP_S3_BUCKET)"
if [ -n "$BUCKET" ] && [[ "$BUCKET" != *"<"* ]]; then
  docker run --rm -v "$BACKUP_DIR:/backups:ro" \
    -e AWS_ACCESS_KEY_ID="$(env_get BACKUP_S3_ACCESS_KEY_ID)" \
    -e AWS_SECRET_ACCESS_KEY="$(env_get BACKUP_S3_SECRET_ACCESS_KEY)" \
    -e AWS_DEFAULT_REGION=auto \
    amazon/aws-cli:2.22.35 s3 cp "/backups/$name" "s3://$BUCKET/postgres/$name" \
    --endpoint-url "$(env_get BACKUP_S3_ENDPOINT)" --only-show-errors
  echo "$(date -u +%FT%TZ) backup OK: $name ($(du -h "$BACKUP_DIR/$name" | cut -f1)), off-site s3://$BUCKET/postgres/$name"
else
  echo "$(date -u +%FT%TZ) backup OK: $name ($(du -h "$BACKUP_DIR/$name" | cut -f1)) - WARNING: no off-site copy (BACKUP_S3_BUCKET not set)"
fi
