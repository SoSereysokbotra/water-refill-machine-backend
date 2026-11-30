#!/usr/bin/env bash
# One-time server hardening (Deployment §8), Ubuntu 22.04/24.04. Run as a sudo user that can log in with an SSH KEY:
#   sudo bash infra/prod/scripts/harden-server.sh
# - firewall: only SSH (22), HTTP (80), HTTPS (443) inbound
# - SSH: keys only, no root login
# - fail2ban (SSH brute force), automatic security updates
# - Docker + log rotation defaults
# Keep your current SSH session open until you have tested a NEW login with your key.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo"; exit 1; }
[ -n "${SUDO_USER:-}" ] && [ -s "/home/$SUDO_USER/.ssh/authorized_keys" ] || {
  echo "No SSH key in /home/${SUDO_USER:-?}/.ssh/authorized_keys: refusing to disable password login"; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ufw fail2ban unattended-upgrades ca-certificates curl

echo "==> Firewall"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

echo "==> SSH: keys only, no root"
cat > /etc/ssh/sshd_config.d/90-wrm-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
EOF
sshd -t && systemctl reload ssh || systemctl reload sshd

echo "==> fail2ban"
cat > /etc/fail2ban/jail.d/wrm.local <<'EOF'
[sshd]
enabled = true
maxretry = 5
bantime = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

echo "==> Automatic security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

echo "==> Docker"
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
usermod -aG docker "$SUDO_USER"
mkdir -p /etc/docker /opt/wrm/backups
[ -f /etc/docker/daemon.json ] || cat > /etc/docker/daemon.json <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "20m", "max-file": "5" } }
EOF
systemctl restart docker
chown "$SUDO_USER":"$SUDO_USER" /opt/wrm /opt/wrm/backups

echo "==> Done. Docker ports bypass ufw: only Caddy publishes ports (80/443) in docker-compose.prod.yml."
echo "    Test a NEW SSH login with your key before closing this session."
