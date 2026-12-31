#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

PID_FILE="logs/server.pid"

fail() {
  printf '%s Check the service and PID file manually.\n' "$*" >&2
  exit 1
}

if [[ ! -e "$PID_FILE" && ! -L "$PID_FILE" ]]; then
  echo "No saved server PID."
  exit 0
fi
[[ -f "$PID_FILE" && ! -L "$PID_FILE" && ! -L logs ]] || fail "Cannot verify the server PID file."
SAVED_PID="$(< "$PID_FILE")"
[[ "$SAVED_PID" =~ ^[1-9][0-9]{0,9}$ ]] && (( SAVED_PID <= 2147483647 )) ||
  fail "The saved server PID is invalid."

process_start() {
  LC_ALL=C TZ=UTC ps -p "$SAVED_PID" -o lstart= 2>/dev/null
}

pid_record() {
  TZ=UTC node -e '
    const [file, processStart] = process.argv.slice(1);
    const stat = require("node:fs").lstatSync(file, { bigint: true });
    if (!stat.isFile()) process.exit(1);
    if (processStart) {
      const startedAt = Date.parse(processStart);
      if (!Number.isFinite(startedAt) || BigInt(startedAt) * 1000000n > stat.mtimeNs) process.exit(1);
    }
    console.log([stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(":"));
  ' "$PID_FILE" "${1-}" 2>/dev/null
}

PID_RECORD="$(pid_record)" || fail "Cannot inspect the saved server PID record."
STARTED="$(process_start)" || fail "Cannot inspect the process for the saved PID."
[[ -n "$STARTED" && "$(pid_record "$STARTED")" == "$PID_RECORD" ]] ||
  fail "The saved PID does not match the process start time."

SERVER_CWD="$(cd apps/web && pwd -P)" || fail "Cannot confirm the app working directory."
SERVER_LOG="$(cd logs && pwd -P)/server.log" || fail "Cannot confirm the server log directory."
PLATFORM="$(uname -s)" || fail "Cannot determine how to verify process ownership."

owns_process() {
  local title cwd="" out="" err="" fd="" item files
  title="$(LC_ALL=C ps -ww -p "$SAVED_PID" -o command= 2>/dev/null)" || return 1
  [[ "$title" == "next-server (v"*")" ]] || return 1
  case "$PLATFORM" in
    Linux)
      cwd="$(readlink "/proc/$SAVED_PID/cwd" 2>/dev/null)" || return 1
      out="$(readlink "/proc/$SAVED_PID/fd/1" 2>/dev/null)" || return 1
      err="$(readlink "/proc/$SAVED_PID/fd/2" 2>/dev/null)" || return 1
      ;;
    Darwin)
      files="$(lsof -a -p "$SAVED_PID" -d cwd,1,2 -Fn 2>/dev/null)" || return 1
      while IFS= read -r item; do
        case "$item" in
          f*) fd="${item#f}" ;;
          n*) case "$fd" in
                cwd) cwd="${item#n}" ;;
                1) out="${item#n}" ;;
                2) err="${item#n}" ;;
              esac ;;
        esac
      done <<< "$files"
      ;;
    *) return 1 ;;
  esac
  [[ "$cwd" == "$SERVER_CWD" && "$out" == "$SERVER_LOG" && "$err" == "$SERVER_LOG" ]]
}

owns_process && [[ "$(process_start)" == "$STARTED" && "$(< "$PID_FILE")" == "$SAVED_PID" &&
  "$(pid_record)" == "$PID_RECORD" ]] || fail "Cannot verify the saved PID belongs to this installation."

echo "Stopping the verified local server PID $SAVED_PID ..."
kill -TERM "$SAVED_PID" 2>/dev/null || fail "The verified server did not accept the stop signal."

process_finished() {
  local current_start status=0 probe_error
  current_start="$(process_start)" || status=$?
  if [[ -n "$current_start" ]]; then
    [[ "$current_start" != "$STARTED" ]]
    return
  fi
  [[ "$status" -le 1 ]] || fail "Cannot check whether the server process stopped."
  if probe_error="$(LC_ALL=C kill -0 "$SAVED_PID" 2>&1)"; then
    return 1
  fi
  [[ "$probe_error" == *"No such process"* ]] || fail "Cannot confirm the server process has exited."
}

for (( attempt = 0; attempt <= 20; attempt++ )); do
  if process_finished; then
    if [[ "$(pid_record)" == "$PID_RECORD" && "$(< "$PID_FILE")" == "$SAVED_PID" ]]; then
      rm -f "$PID_FILE"
    fi
    echo "Server stopped."
    exit 0
  fi
  [[ "$attempt" -eq 20 ]] || sleep 0.25
done

fail "Could not confirm the server stopped within 5 seconds."
