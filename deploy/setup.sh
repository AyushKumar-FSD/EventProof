#!/usr/bin/env bash
# Run on a fresh, user-owned Ubuntu 24.04 VM after checking the OCI free allocation.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${1:-}
if [[ ! $host =~ ^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$ ]]; then
  echo 'Pass a DNS hostname without https:// or a path.' >&2
  exit 1
fi
getent ahostsv4 "$host" >/dev/null || { echo 'Check the DNS A record first.' >&2; exit 1; }
sudo apt-get update
sudo apt-get install -y docker.io docker-compose-v2 curl openssl ca-certificates
sudo systemctl enable --now docker
umask 077
if [[ ! -e .env ]]; then
  password=$(openssl rand -hex 32)
  printf 'PUBLIC_HOST=%s\nPOSTGRES_PASSWORD=%s\n' "$host" "$password" > .env
elif ! grep -Fxq "PUBLIC_HOST=$host" .env; then
  echo 'Existing .env retained. Check PUBLIC_HOST before continuing.' >&2
  exit 1
fi
chmod 600 .env
bash deploy/update.sh --initial
echo "Open https://$host/#guide after certificate issuance."
