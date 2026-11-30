# Phase 9: Production Deployment — what YOU do

Everything that can be built without servers is done and was rehearsed on the PC (see the end). This guide is the part only a person can do: create servers and accounts, and put secrets in the right places. Do it when you have a physical card.

```text
GitHub (merge to main) ──▶ CI green ──▶ build images (GHCR) ──▶ STAGING server (automatic)
                                                              └─▶ you click "Approve" ──▶ PRODUCTION server
Each server:  Caddy (HTTPS) ─▶ api-1 + api-2 ─┐
                              dashboard        ├─▶ PostgreSQL (managed in production)
              worker  ·  redis                ┘    EMQX · ABA · Telegram · R2 (backups)
```

Files: `infra/prod/` (layout, Caddyfile, scripts), `.github/workflows/deploy.yml`, `apps/dashboard/Dockerfile`.

---

## Part A: Accounts and servers (≈ 1–2 h, once)

| # | What | Notes |
|---|---|---|
| A1 | **Domain name** (e.g. from Cloudflare Registrar, ≈ $10/year) | Needed for `api.<domain>` and `dashboard.<domain>` |
| A2 | **2 servers**, Singapore, Ubuntu 24.04, ≥ 2 GB RAM (production 4 GB), **static IP** | Staging can be the Oracle free VM; production a paid VPS (≈ $12–24/month) |
| A3 | **Managed PostgreSQL** for production (≥ 25 connections) | Staging may use the built-in database (`local-db`, see B3) |
| A4 | **EMQX**: a second deployment `wrm-staging` (staging) — production keeps `d41b5d19…` or a new `wrm-prod` | Each has its own `wrm-backend` user |
| A5 | **Cloudflare R2** bucket `wrm-backups` + an API token (read/write that bucket) | Free up to 10 GB. Add a lifecycle rule: delete after 30 days |
| A6 | DNS: `api.<domain>` and `dashboard.<domain>` → production IP; `api-staging.<domain>`, `dashboard-staging.<domain>` → staging IP | Cloudflare DNS, "DNS only" (grey cloud) for the first certificate |

## Part B: Prepare each server (≈ 20 min per server)

B1. Log in with your SSH key, then lock the server down:
```bash
sudo mkdir -p /opt/wrm && sudo chown $USER /opt/wrm
git clone git@github.com:SoSereysokbotra/water-refill-machine-backend.git /opt/wrm/water-refill-machine
sudo bash /opt/wrm/water-refill-machine/infra/prod/scripts/harden-server.sh
```
(The repo needs a read-only **deploy key**, same as `readmePhase3_5.md` B3.) Log out and in again, test that SSH still works **before** closing the old window.

B2. Make a **deploy user key** for GitHub Actions (on your PC):
```powershell
ssh-keygen -t ed25519 -f $env:USERPROFILE\.ssh\wrm-deploy -N '""'
```
Add `wrm-deploy.pub` to `~/.ssh/authorized_keys` on both servers.

B3. Write the settings once by hand to test (later GitHub writes them): copy `infra/prod/.env.prod.example` → `infra/prod/.env`, fill it in.
- Staging: `APP_ENV=staging`, `PAYWAY_MODE=sandbox`, EMQX `wrm-staging`. Without a managed DB: `DATABASE_URL=postgresql://wrm:<pw>@postgres:5432/wrm?connection_limit=5` + `POSTGRES_PASSWORD=<pw>` (the deploy script then starts the database container itself).
- Production: `APP_ENV=production`, `PAYWAY_MODE=live` (only with the ABA live account), managed `DATABASE_URL` / `DIRECT_DATABASE_URL`.

B4. Daily off-site backup (production):
```bash
crontab -e
15 3 * * * /opt/wrm/water-refill-machine/infra/prod/scripts/backup.sh >> /opt/wrm/backups/backup.log 2>&1
```

## Part C: GitHub (≈ 15 min, once)

1. **Settings → Environments → New**: `staging`, then `production` → tick **Required reviewers** → add yourself. *(This is the "Approve" button.)*
2. In **each** environment add these secrets:

| Secret | Value |
|---|---|
| `SSH_HOST` | server IP |
| `SSH_USER` | your server user |
| `SSH_PRIVATE_KEY` | content of `wrm-deploy` (the private key file) |
| `SSH_KNOWN_HOSTS` | output of `ssh-keyscan <server IP>` |
| `ENV_FILE` | the complete `infra/prod/.env` for that server |

3. **Settings → Secrets and variables → Actions → Variables**: `DEPLOY_ENABLED` = `true`. *(Until then the Deploy workflow does nothing.)*
4. **Settings → Branches**: protect `main` (require the CI check).

## Part D: First deploy and checks

1. Merge anything to `main` (or **Actions → Deploy → Run workflow**). Staging deploys by itself; production waits for your **Approve**.
2. First admin on each server (once), from the server:
   ```bash
   cd /opt/wrm/water-refill-machine/infra/prod
   KEY=<ADMIN_API_KEY from .env>
   docker compose -f docker-compose.prod.yml --env-file .env --env-file .release exec api-1 \
     node -e "fetch('http://127.0.0.1:3000/v1/users',{method:'POST',headers:{'X-Admin-Key':'$KEY','Content-Type':'application/json'},body:JSON.stringify({email:'you@example.com',password:'<strong>',name:'Owner',role:'admin'})}).then(r=>console.log(r.status))"
   ```
   Then remove `ADMIN_API_KEY` from the GitHub `ENV_FILE` secret (next deploy drops it).
3. **ABA**: send the production IP + `https://api.<domain>/v1/payway/callback` for whitelisting.
4. **EMQX per machine** (Deployment §8): in the EMQX console create one user per machine (`wrm-esp32-<nnn>`) and an **ACL**: that user may only publish/subscribe `wrm/<MACHINE_ID>/#`; `wrm-backend` may use `wrm/#` and `$share/backend/#`. Put each machine's own user/password in its ESP32 `secrets.h`.
5. **Monthly restore drill** (production server): `bash infra/prod/scripts/restore-test.sh` → note the result in `docs/PROGRESS.md`.
6. Move the pilot: `laptop.ps1 backup` on the PC → copy the `.dump` to the server → restore into the new database (`pg_restore`, ask Claude) → stop the PC pilot (only one backend per EMQX).

## Definition of Done (Phase 9)
- [ ] Merge to `main` → staging automatically; production after approval
- [ ] `[MANUAL CHECK]` Restore drill passed; connection count within budget at 10× load
- [ ] `PROGRESS.md` updated with handoff note

## Already rehearsed on the PC (2026-11-30)
- Full layout (2 API + worker + dashboard + Redis + Caddy + PostgreSQL) deployed with `deploy.sh`: migrations once, both APIs healthy, routing/`/metrics` 404/login 401 correct.
- **Rolling update under load**: 20 simulated machines sent 1,480 `pay/request` during the update → 1,480 payments, 0 missing, 0 duplicates (local Mosquitto; repeat once on staging with EMQX).
- **Broken release** → api-1 unhealthy → automatic rollback; api-2 kept serving.
- **Redis wiped** → payments still created; sweep schedules back within 60 s; stale payments expired.
- **Restore drill** with the real pilot backup: passed in 6 s.
