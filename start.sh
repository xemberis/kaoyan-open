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

case "${READY_CODE}" in
  0) ;;
  1)
    if [ ! -f "apps/web/.next/BUILD_ID" ]; then
      npm run build
    fi
    echo " Starting local server on 127.0.0.1:${PORT} ..."
    node scripts/launch-server.mjs "${PORT}"
    node scripts/wait-ready.mjs "${URL}/api/health" 30000 --match-build
    ;;
  2)
    echo " [ERROR] This installation is running an earlier build. Stop the old service manually or use PORT=3121." >&2
    exit 1
    ;;
  3)
    echo " [ERROR] Cannot verify the installation and data selection on port ${PORT}. Use PORT=3121." >&2
    exit 1
    ;;
  4)
    echo " [ERROR] An older service does not report its instance. Use PORT=3121 or stop it from its original folder." >&2
    exit 1
    ;;
  *)
    echo " [ERROR] The local readiness check could not run." >&2
    exit 1
    ;;
esac

echo " Server ready at ${URL}"
echo " Run bash stop.sh to stop the background server."

if [ "${NO_BROWSER}" -eq 0 ]; then
  if command -v open >/dev/null 2>&1; then
    open "${URL}" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${URL}" >/dev/null 2>&1 || true
  fi
fi
