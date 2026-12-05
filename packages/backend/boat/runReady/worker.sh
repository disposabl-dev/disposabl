#!/usr/bin/env bash
# Executed by Boat on a blank, non-snapshotting device worker.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
state=/var/tmp/disposabl-run-ready
unit=disposabl-run-ready-devices
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"

android_home() {
  local sdk="$state/image/android"
  local adb="$sdk/sdk/platform-tools/adb"
  local home
  export LD_LIBRARY_PATH="$sdk/lib"
  home=$(timeout 3 "$adb" -s emulator-5558 shell cmd package resolve-activity --brief \
    -a android.intent.action.MAIN -c android.intent.category.HOME | tr -d '\r' | tail -1) || return
  [[ "$home" == */* ]] || return 1
  timeout 3 "$adb" -s emulator-5558 shell dumpsys activity activities |
    awk '/topResumedActivity/ {print}' | grep -Fq -- "$home"
}

if [[ ${1:-} == alive ]]; then
  test -f "$state/ready"
  systemctl --user is-active --quiet "$unit"
  exit
fi

devices_healthy() {
  systemctl --user is-active --quiet "$unit" || return
  test -s "$state/session/ios/ready" || return
  local sdk="$state/image/android"
  local adb="$sdk/sdk/platform-tools/adb"
  export LD_LIBRARY_PATH="$sdk/lib"
  test "$(timeout 3 "$adb" -s emulator-5558 shell getprop sys.boot_completed | tr -d '\r')" = 1 || return
  timeout 3 "$adb" -s emulator-5558 shell cmd package path android | grep '^package:' >/dev/null || return
  DISPOSABL_CHECKPOINT_STATE="$state/session/ios" timeout 5 /bin/bash "$state/image/ios/restore.sh" \
    guest exec /usr/local/bin/disposabl-duo iphone-duo ready
}

if [[ ${1:-} == status ]]; then
  test -s "$state/ready"
  devices_healthy
  exit
fi

manifest_hash=${1:?Missing device image layout or release manifest checksum}
[[ "$manifest_hash" == sealed-v1 || "$manifest_hash" =~ ^[a-f0-9]{64}$ ]]
install -d -m 700 "$state"
# A failed session belongs to a disposable worker and is replaced by the caller.
cleanup() {
  local result=$?
  rm -f "$here/image.url" "$here/manifest.url" "$here/image.key"
  if (( result != 0 )); then
    systemctl --user stop "$unit" 8>&- 2>/dev/null || true
    if mountpoint -q "$state/image"; then sudo -n umount -- "$state/image" || true; fi
    printf '%s\n' "$result" > "$state/failed"
  fi
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
test ! -e "$state/ready" && test ! -e "$state/session"
test -r /dev/kvm && test -w /dev/kvm
test ! -e /opt/disposabl-devices
date +SETUP_STARTED=%s.%N
if [[ "$manifest_hash" == sealed-v1 ]]; then
  python3 "$here/sealed-image.py" fetch "$here/image.url" "$here/metadata.json" \
    "$here/image.crt" "$here/image.key" "$state/devices.sqsh"
  rm -f "$here/image.url" "$here/image.key"
else
  manifest_url=$(<"$here/manifest.url")
  curl --fail --silent --show-error --max-time 12 --max-filesize 131072 \
    --config - --output "$state/manifest.json" <<CURL
url = "$manifest_url"
CURL
  printf '%s  %s\n' "$manifest_hash" "$state/manifest.json" | sha256sum --strict -c --quiet
  python3 "$here/ranges.py" fetch "$state/manifest.json" "$here/image.url" "$state/devices.sqsh"
fi
install -d -m 700 "$state/image"
sudo -n mount -t squashfs -o loop,ro -- "$state/devices.sqsh" "$state/image"
date +IMAGE_MOUNTED=%s.%N
systemd-run --user --unit="$unit" --collect --quiet --property=KillMode=control-group -- \
  /bin/bash "$state/image/launch-devices.sh" "$state/session" 8>&-
deadline=$((SECONDS + 100))
# Do not let a readiness probe start a competing ADB server while Android boots.
until [[ -s "$state/session/ios/ready" ]] &&
    grep -q '^READY mode=cold ' "$state/session/android.log" 2>/dev/null &&
    android_home && devices_healthy; do
  (( SECONDS < deadline )) && systemctl --user is-active --quiet "$unit" || exit 1
  sleep 0.5
done
date +DEVICES_READY=%s.%N > "$state/ready.pending"
mv "$state/ready.pending" "$state/ready"
cat "$state/ready"
