#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_ROOT="${UCL_HOSTED_DATA_ROOT:-/srv/ucl-study/data}"
RELAY_ENV="${UCL_HOSTED_RELAY_ENV:-/srv/ucl-study/secrets/relay.env}"
IMAGE="${UCL_HOSTED_IMAGE:-ucl-study-connector:oci-spike}"

if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
else
  DOCKER=(sudo docker)
fi

if [[ ! -f "$RELAY_ENV" ]]; then
  echo "Missing relay env file: $RELAY_ENV" >&2
  exit 1
fi

if [[ ! -f "$DATA_ROOT/moodle-browser-storage-state.json" ]]; then
  echo "Missing Moodle storage state under $DATA_ROOT." >&2
  exit 1
fi

if [[ ! -f "$DATA_ROOT/union-browser-profile/storage-state.json" ]]; then
  echo "Missing Students' Union storage state under $DATA_ROOT." >&2
  exit 1
fi

cd "$REPO_ROOT"
"${DOCKER[@]}" build -f Dockerfile.hosted -t "$IMAGE" .

COMMON=(
  --rm
  --init
  --ipc=host
  --env-file "$RELAY_ENV"
  -e UCL_STUDY_DISABLE_PRIMO=1
  -e UCL_MOODLE_BROWSER_PROFILE=/data/moodle-browser-profile
  -e UCL_UNION_BROWSER_PROFILE=/data/union-browser-profile
  -e UCL_DOCUMENT_CACHE_DIR=/data/document-cache
  -v "$DATA_ROOT:/data"
)

"${DOCKER[@]}" run "${COMMON[@]}" "$IMAGE" \
  xvfb-run -a node dist/chatgpt/hosted-preflight.js --require-private-state --launch-browser

"${DOCKER[@]}" run "${COMMON[@]}" "$IMAGE" \
  xvfb-run -a node dist/auth/moodle-mcp-verify.js

"${DOCKER[@]}" run "${COMMON[@]}" "$IMAGE" \
  node dist/auth/union-mcp-verify.js

cat <<'EOF'
Private-provider verification completed.

This proves the saved provider state is usable from this host only if the two
verifiers above returned authenticated Moodle and Students' Union data. The
final laptop-off proof still requires starting the companion and invoking those
tools through the Cloudflare relay from ChatGPT while the Windows machine is off.
EOF
