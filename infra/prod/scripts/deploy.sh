#!/usr/bin/env bash
# Rolling deploy with automatic rollback (Deployment §4–§5). Run on the server from the repo checkout:
#   bash infra/prod/scripts/deploy.sh <api-image> <dashboard-image>
#   e.g. ghcr.io/<owner>/wrm-api:<sha> ghcr.io/<owner>/wrm-dashboard:<sha>
#
# 1. pull images   2. backup (APP_ENV=production)   3. migrate once (expand -> migrate -> contract rule)
# 4. api-1, then api-2 (Caddy keeps serving from the other), each must become healthy
# 5. worker + dashboard   6. smoke test   -> on any failure: previous images are restored.
# The images in use are kept in infra/prod/.release (previous one in .release.prev).
set -euo pipefail
cd "$(dirname "$0")/.."                       # infra/prod
API_IMAGE="${1:?usage: deploy.sh <api-image> <dashboard-image>}"
DASH_IMAGE="${2:?usage: deploy.sh <api-image> <dashboard-image>}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
[ -f .env ] || { echo "Missing infra/prod/.env (copy .env.prod.example)"; exit 1; }

PROFILE_ARGS=()
if grep -q '^DATABASE_URL=.*@postgres:' .env; then PROFILE_ARGS=(--profile local-db); fi
# Optional extra compose file (staging tweaks, PC rehearsal); DEPLOY_SKIP_PULL=1 for locally built images
OVERRIDE_ARGS=()
if [ -n "${DEPLOY_COMPOSE_OVERRIDE:-}" ]; then OVERRIDE_ARGS=(-f "$DEPLOY_COMPOSE_OVERRIDE"); fi

write_release() { printf 'WRM_API_IMAGE=%s\nWRM_DASHBOARD_IMAGE=%s\n' "$1" "$2" > "$3"; }
dc() { docker compose -f docker-compose.prod.yml "${OVERRIDE_ARGS[@]}" --env-file .env --env-file "$RELEASE_FILE" "${PROFILE_ARGS[@]}" "$@"; }

wait_healthy() { # <service>
  local id status
  for _ in $(seq 1 "$HEALTH_TIMEOUT"); do
    id=$(dc ps -q "$1" 2>/dev/null || true)
    status=$([ -n "$id" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)
    case "$status" in healthy) return 0 ;; unhealthy|exited|dead) break ;; esac
    sleep 1
  done
  echo "  $1 not healthy (status: ${status:-unknown})"; dc logs --tail 40 "$1" || true
  return 1
}

smoke() { # readiness of both API instances (DB, Redis, MQTT)
  for svc in api-1 api-2; do
    dc exec -T "$svc" node -e "fetch('http://127.0.0.1:3000/health/ready').then(async r=>{const t=await r.text();console.log('  $svc',t);process.exit(r.ok?0:1)}).catch(()=>process.exit(1))" || return 1
  done
}

roll_to() { # <release-file>: recreate app services one by one with that release
  RELEASE_FILE="$1"
  for svc in api-1 api-2; do
    dc up -d --no-deps "$svc" && wait_healthy "$svc" || return 1
  done
  dc up -d --no-deps worker dashboard
  wait_healthy dashboard
}

rollback() {
  echo "!! Deploy failed -> rolling back"
  if [ -f .release.prev ]; then
    if roll_to .release.prev; then cp .release.prev .release; echo "!! Rolled back to: $(tr '\n' ' ' < .release)"; else echo "!! ROLLBACK FAILED: check the server now"; fi
  else
    echo "!! No previous release (first deploy): nothing to roll back to"
  fi
  exit 1
}

echo "==> Deploy $API_IMAGE / $DASH_IMAGE"
[ -f .release ] && cp .release .release.prev
write_release "$API_IMAGE" "$DASH_IMAGE" .release.next
RELEASE_FILE=.release.next

echo "==> 1. Pull images"
if [ "${DEPLOY_SKIP_PULL:-}" != 1 ]; then dc pull api-1 dashboard; fi

if grep -q '^APP_ENV=production' .env; then
  echo "==> 2. Backup before deploy"
  bash scripts/backup.sh
fi

echo "==> 3. Database migrations"
dc up -d redis ${PROFILE_ARGS:+postgres}
[ ${#PROFILE_ARGS[@]} -gt 0 ] && wait_healthy postgres
dc run --rm migrate || { echo "!! Migration failed (database unchanged or partially migrated: check before retrying)"; [ -f .release.prev ] && cp .release.prev .release; exit 1; }

echo "==> 4-5. Rolling restart"
roll_to .release.next || rollback

echo "==> 6. Smoke test"
smoke || rollback

dc up -d --no-deps caddy
mv .release.next .release
docker image prune -f >/dev/null
echo "==> Deploy OK: $(tr '\n' ' ' < .release)"
