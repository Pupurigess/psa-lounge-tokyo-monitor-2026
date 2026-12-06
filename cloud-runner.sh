#!/usr/bin/env bash
set -u
umask 077
: "${PSA_MONITOR_DIR:?PSA_MONITOR_DIR is required}"
exec 9>"$PSA_MONITOR_DIR/runner.lock"
flock -n 9 || exit 0
printf '%s\n' "$$" >"$PSA_MONITOR_DIR/runner.pid"
child=
cleanup() {
  if [[ -n "$child" ]]; then
    kill "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  rm -f "$PSA_MONITOR_DIR/runner.pid"
}
trap 'exit 0' TERM INT
trap cleanup EXIT
cd -- "$(dirname -- "${BASH_SOURCE[0]}")" || exit 1
cutoff="$(node --input-type=module -e 'import {STOP_AT} from "./calendar.js"; process.stdout.write(String(STOP_AT / 1000));')" || exit 1
while true; do
  node cloud-runner.js &
  child=$!
  wait "$child"
  result=$?
  child=
  if [[ $result == 0 || $(date -u +%s) -ge "$cutoff" ]]; then break; fi
  printf 'Runner exited with status %s. Restarting in 60 seconds.\n' "$result" >&2
  sleep 60
done
