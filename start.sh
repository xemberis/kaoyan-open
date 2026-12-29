#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3120}"
URL="http://127.0.0.1:${PORT}"
NO_BROWSER=0
if [ "${1:-}" = "--no-browser" ]; then
  NO_BROWSER=1
fi

echo ""
echo " ============================================="
echo "  Kaoyan Open (Local Offline Study Engine)"
echo "  URL: ${URL}"
echo " ============================================="
echo ""

set +e
node scripts/wait-ready.mjs "${URL}/api/health" 1200 --match-build >/dev/null 2>&1
READY_CODE=$?
set -e

if [ "${READY_CODE}" -ne 0 ]; then
  if [ "${READY_CODE}" -eq 2 ]; then
    echo " Detected updated build, restarting local server..."
    ./stop.sh >/dev/null 2>&1 || true
  fi
  if [ ! -f "apps/web/.next/BUILD_ID" ]; then
    npm run build
  fi
  echo " Starting local server on 127.0.0.1:${PORT} ..."
  node scripts/launch-server.mjs "${PORT}"
  node scripts/wait-ready.mjs "${URL}/api/health" 30000 --match-build
fi

echo " Server ready at ${URL}"
echo " Run ./stop.sh to stop the background server."

if [ "${NO_BROWSER}" -eq 0 ]; then
  if command -v open >/dev/null 2>&1; then
    open "${URL}" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${URL}" >/dev/null 2>&1 || true
  fi
fi
