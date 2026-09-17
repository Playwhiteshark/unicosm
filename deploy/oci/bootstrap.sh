#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -m)" != "aarch64" ]]; then
  echo "This spike is intended for an OCI Ampere A1 ARM64 VM; found $(uname -m)." >&2
  exit 1
fi

if ! grep -q '^ID=ubuntu' /etc/os-release; then
  echo "This bootstrap is written for Ubuntu on OCI." >&2
  exit 1
fi

sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  ca-certificates \
  docker.io \
  docker-compose-v2 \
  git

sudo systemctl enable --now docker

sudo install -d -m 0755 /srv/ucl-study
sudo install -d -m 0700 -o "$USER" -g "$USER" /srv/ucl-study/data
sudo install -d -m 0700 -o "$USER" -g "$USER" /srv/ucl-study/data/union-browser-profile
sudo install -d -m 0700 -o "$USER" -g "$USER" /srv/ucl-study/data/document-cache
sudo install -d -m 0700 -o "$USER" -g "$USER" /srv/ucl-study/secrets

if ! id -nG "$USER" | tr ' ' '\n' | grep -qx docker; then
  sudo usermod -aG docker "$USER"
  echo "Added $USER to the docker group. Sign out and reconnect before using docker without sudo."
fi

cat <<'EOF'
OCI host bootstrap complete.

No application port was opened. Keep OCI ingress restricted to SSH administration only.
Next:
  1. clone/update this private repository on the VM;
  2. securely push the provider storage-state files and relay.env from Windows;
  3. run deploy/oci/verify-private-providers.sh;
  4. start deploy/oci/docker-compose.yml.
EOF
