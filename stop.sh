#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

PID_FILE="logs/server.pid"
FOUND=0

if [ -f "${PID_FILE}" ]; then
  SAVED_PID="$(tr -d '[:space:]' < "${PID_FILE}")"
  if [ -n "${SAVED_PID}" ] && kill -0 "${SAVED_PID}" 2>/dev/null; then
    COMM="$(ps -p "${SAVED_PID}" -o comm= 2>/dev/null || true)"
    if echo "${COMM}" | grep -qi "node"; then
      echo "Stopping verified Node PID ${SAVED_PID} ..."
      kill "${SAVED_PID}" 2>/dev/null || kill -9 "${SAVED_PID}" 2>/dev/null || true
      FOUND=1
    fi
  fi
  rm -f "${PID_FILE}"
fi

if [ "${FOUND}" -eq 0 ]; then
  echo "No verified server PID running."
else
  echo "Server stopped."
fi
