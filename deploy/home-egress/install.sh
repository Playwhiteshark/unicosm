#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this installer as root." >&2
  exit 1
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ENV_FILE=/etc/ucl-egress/agent.env
ADMIN_ENV_FILE=/etc/ucl-egress/admin.env

if [ ! -f "$ENV_FILE" ]; then
  echo "$ENV_FILE must already exist." >&2
  exit 1
fi
if [ "$(stat -c '%a' "$ENV_FILE")" != "600" ]; then
  echo "$ENV_FILE must have mode 600." >&2
  exit 1
fi
if [ -f "$ADMIN_ENV_FILE" ] && [ "$(stat -c '%a' "$ADMIN_ENV_FILE")" != "600" ]; then
  echo "$ADMIN_ENV_FILE must have mode 600." >&2
  exit 1
fi
# The unprivileged account the agents run as: UCL_EGRESS_USER, else the user
# who ran sudo. Never root.
EGRESS_USER=${UCL_EGRESS_USER:-${SUDO_USER:-}}
if [ -z "$EGRESS_USER" ] || [ "$EGRESS_USER" = "root" ]; then
  echo "Run with sudo from the agent's user account, or set UCL_EGRESS_USER." >&2
  exit 1
fi
if ! id "$EGRESS_USER" >/dev/null 2>&1; then
  echo "User $EGRESS_USER must already exist." >&2
  exit 1
fi

install -d -m 0755 -o "$EGRESS_USER" -g "$EGRESS_USER" /opt/ucl-egress
install -m 0755 -o "$EGRESS_USER" -g "$EGRESS_USER" "$SCRIPT_DIR/egress_agent.py" /opt/ucl-egress/egress_agent.py
install -m 0644 -o "$EGRESS_USER" -g "$EGRESS_USER" "$SCRIPT_DIR/requirements.txt" /opt/ucl-egress/requirements.txt
python3 -m venv /opt/ucl-egress/venv
/opt/ucl-egress/venv/bin/python -m pip install --upgrade pip
/opt/ucl-egress/venv/bin/python -m pip install --requirement /opt/ucl-egress/requirements.txt
sed "s/@EGRESS_USER@/$EGRESS_USER/g" "$SCRIPT_DIR/ucl-egress-agent.service" > /etc/systemd/system/ucl-egress-agent.service
chmod 0644 /etc/systemd/system/ucl-egress-agent.service
if [ -f "$ADMIN_ENV_FILE" ]; then
  sed "s/@EGRESS_USER@/$EGRESS_USER/g" "$SCRIPT_DIR/ucl-admin-agent.service" > /etc/systemd/system/ucl-admin-agent.service
  chmod 0644 /etc/systemd/system/ucl-admin-agent.service
fi
systemctl daemon-reload
systemctl enable --now ucl-egress-agent.service
if [ -f "$ADMIN_ENV_FILE" ]; then
  systemctl enable --now ucl-admin-agent.service
fi
