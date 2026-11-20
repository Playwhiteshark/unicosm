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
if ! id egress-user >/dev/null 2>&1; then
  echo "User egress-user must already exist." >&2
  exit 1
fi

install -d -m 0755 -o egress-user -g egress-user /opt/ucl-egress
install -m 0755 -o egress-user -g egress-user "$SCRIPT_DIR/egress_agent.py" /opt/ucl-egress/egress_agent.py
install -m 0644 -o egress-user -g egress-user "$SCRIPT_DIR/requirements.txt" /opt/ucl-egress/requirements.txt
python3 -m venv /opt/ucl-egress/venv
/opt/ucl-egress/venv/bin/python -m pip install --upgrade pip
/opt/ucl-egress/venv/bin/python -m pip install --requirement /opt/ucl-egress/requirements.txt
install -m 0644 "$SCRIPT_DIR/ucl-egress-agent.service" /etc/systemd/system/ucl-egress-agent.service
if [ -f "$ADMIN_ENV_FILE" ]; then
  install -m 0644 "$SCRIPT_DIR/ucl-admin-agent.service" /etc/systemd/system/ucl-admin-agent.service
fi
systemctl daemon-reload
systemctl enable --now ucl-egress-agent.service
if [ -f "$ADMIN_ENV_FILE" ]; then
  systemctl enable --now ucl-admin-agent.service
fi
