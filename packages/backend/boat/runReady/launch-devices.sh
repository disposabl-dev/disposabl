#!/usr/bin/env bash
# Run directly from the read-only SquashFS. Each start gets local, disposable state.
set -euo pipefail
image="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
state=${1:?Pass a short, unused writable state path for this worker}
[[ "$state" == /var/tmp/* && ! -e "$state" ]]
mkdir -m 700 "$state"
export DISPOSABL_CHECKPOINT_STATE="$state/ios"
mkdir -m 700 "$state/android"
TMPDIR="$state/android" bash "$image/android/start.sh" cold > "$state/android.log" 2>&1 &
android=$!
bash "$image/ios/restore.sh" > "$state/ios.log" 2>&1 &
ios=$!
cleanup() {
  kill "$android" "$ios" 2>/dev/null || true
  wait "$android" "$ios" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM
wait "$android"
emulator=$(sed -n 's/^READY .* pid=\([0-9][0-9]*\)$/\1/p' "$state/android.log")
[[ "$emulator" =~ ^[0-9]+$ ]]
deadline=$((SECONDS + 120))
until [[ -s "$state/ios/ready" ]]; do
  ((SECONDS < deadline)) && kill -0 "$ios" 2>/dev/null || exit 1
  sleep 0.2
done
printf 'Both devices passed their service checks at %s\n' "$(date +%s.%N)"
while kill -0 "$ios" "$emulator" 2>/dev/null; do sleep 1; done
exit 1
