#!/usr/bin/env bash
# Run from the immutable package on an otherwise blank Ubuntu worker.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
mode=${1:-cold}
[[ $mode == cold || $mode == quick ]] || { echo 'Usage: start.sh [cold|quick]' >&2; exit 2; }
port=${ANDROID_EMULATOR_PORT:-5558}
[[ $port =~ ^[0-9]+$ ]] && ((port >= 5554 && port <= 5680 && port % 2 == 0)) || { echo 'Invalid emulator port' >&2; exit 2; }
[[ -r /dev/kvm && -w /dev/kvm ]] || { echo 'KVM is unavailable to this user' >&2; exit 1; }
export ANDROID_HOME="$root/sdk" ANDROID_SDK_ROOT="$root/sdk"
export LD_LIBRARY_PATH="$root/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
state=$(mktemp -d "${TMPDIR:-/var/tmp}/run-ready-android.XXXXXXXX")
export ANDROID_AVD_HOME="$state/avd" ANDROID_USER_HOME="$state/user"
mkdir -p "$ANDROID_AVD_HOME/pixel10.avd" "$ANDROID_USER_HOME"
cat >"$ANDROID_AVD_HOME/pixel10.ini" <<INI
avd.ini.encoding=UTF-8
path=$ANDROID_AVD_HOME/pixel10.avd
target=android-37.0
INI
cat >"$ANDROID_AVD_HOME/pixel10.avd/config.ini" <<'INI'
AvdId=pixel10
avd.ini.displayname=Pixel 10 Pro
abi.type=x86_64
hw.cpu.arch=x86_64
tag.id=default
tag.display=Default Android System Image
image.sysdir.1=system-images/android-37.0/default/x86_64/
hw.device.name=pixel_10_pro
hw.lcd.width=1280
hw.lcd.height=2856
hw.lcd.density=480
hw.ramSize=2048
hw.cpu.ncore=2
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
hw.audioInput=no
hw.audioOutput=no
disk.dataPartition.size=6G
INI
cp "$ANDROID_AVD_HOME/pixel10.avd/config.ini" "$state/clean-config.ini"
adb="$ANDROID_HOME/platform-tools/adb"
serial="emulator-$port"
log="$state/emulator.log"
# Fail closed if that serial is already in use. Never kill another session.
if "$adb" devices | awk '{print $1}' | grep -Fxq "$serial"; then echo "$serial already in use" >&2; exit 1; fi
start() {
  local boot=$1
  local -a snapshot=(-no-snapshot)
  [[ $boot == quick ]] && snapshot=(-no-snapshot-save)
  "$ANDROID_HOME/emulator/emulator" -avd pixel10 -port "$port" -accel on -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect "${snapshot[@]}" >"$log" 2>&1 </dev/null &
  pid=$!
}
ready() {
  local deadline=$((SECONDS + ${ANDROID_BOOT_TIMEOUT:-180}))
  until [[ $(timeout 3 "$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r\n' || true) == 1 ]] && timeout 3 "$adb" -s "$serial" shell cmd package path android 2>/dev/null | grep -q '^package:'; do
    ((SECONDS < deadline)) && kill -0 "$pid" 2>/dev/null || return 1
    sleep 1
  done
}
if [[ $mode == quick ]]; then
  seed=${ANDROID_QUICK_BOOT_SEED:?Set ANDROID_QUICK_BOOT_SEED to an independently verified app-free AVD directory}
  test -s "$seed/snapshots/default_boot/ram.bin" || { echo 'Quick Boot seed missing RAM image' >&2; exit 1; }
  cp -a "$seed/." "$ANDROID_AVD_HOME/pixel10.avd/"
  # Seed must use the same AVD name and SDK layout. Snapshot load is verified below.
  cp "$state/clean-config.ini" "$ANDROID_AVD_HOME/pixel10.avd/config.ini"
  start quick
  if ready && grep -qi 'Successfully loaded snapshot' "$log"; then
    printf 'READY mode=quick serial=%s state=%s log=%s pid=%s\n' "$serial" "$state" "$log" "$pid"; exit 0
  fi
  echo 'Quick Boot failed verification; retrying with a fresh cold AVD' >&2
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  # Remove all seed state, retaining the known clean config.
  rm -rf -- "$ANDROID_AVD_HOME/pixel10.avd"
  mkdir -p "$ANDROID_AVD_HOME/pixel10.avd"
  cp "$state/clean-config.ini" "$ANDROID_AVD_HOME/pixel10.avd/config.ini"
fi
start cold
if ! ready; then tail -n 60 "$log" >&2; exit 1; fi
printf 'READY mode=cold serial=%s state=%s log=%s pid=%s\n' "$serial" "$state" "$log" "$pid"
