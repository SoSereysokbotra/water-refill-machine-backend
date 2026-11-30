#!/usr/bin/env bash
# Monthly restore drill (Deployment §7): restore a backup into a THROWAWAY PostgreSQL container and check it.
# Never touches the real database.
#   bash infra/prod/scripts/restore-test.sh                 # newest file in /opt/wrm/backups
#   bash infra/prod/scripts/restore-test.sh <file.dump>
# Pass = restore without errors, migrations table present, row counts printed. Record the result in PROGRESS.md.
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/opt/wrm/backups}"
file="${1:-$(ls -1t "$BACKUP_DIR"/wrm-*.dump 2>/dev/null | head -1 || true)}"
[ -n "$file" ] && [ -s "$file" ] || { echo "No backup found (give a file or check $BACKUP_DIR)"; exit 1; }
file="$(cd "$(dirname "$file")" && pwd)/$(basename "$file")"

name="wrm-restore-test-$$"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

echo "==> Restoring $(basename "$file") into a temporary database"
start=$(date +%s)
docker run -d --name "$name" -e POSTGRES_PASSWORD=restore-test -e POSTGRES_USER=wrm -e POSTGRES_DB=wrm \
  -v "$file:/restore.dump:ro" postgres:16-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "$name" pg_isready -U wrm -d wrm >/dev/null 2>&1 && break; sleep 1; done
docker exec "$name" pg_restore -U wrm -d wrm --no-owner --no-privileges --exit-on-error /restore.dump

echo "==> Checks"
docker exec "$name" psql -U wrm -d wrm -v ON_ERROR_STOP=1 -At -c "
  select 'migrations applied: ' || count(*) from _prisma_migrations where finished_at is not null;
  select 'payments: ' || count(*) || ', last: ' || coalesce(max(created_at)::text, '-') from payments;
  select 'machines: ' || count(*) from machines;
  select 'users: ' || count(*) from users;
  select 'alerts: ' || count(*) from alerts;"
echo "==> Restore drill PASSED in $(( $(date +%s) - start )) s (RTO target <= 1 h)"
