#!/usr/bin/env bash
# Build and save the private `disposabl-devices` Boat snapshot (8 vCPU / 16 GB) containing:
#   - Android API 36 x86_64 Emulator + clean Quick Boot snapshot under /opt/disposabl-devices/android
#   - iPhone Duo (agent-sim v0.1.0 + patched x86sim 0.5.2 + /opt/x86sim Darling + iOS 27.2 24B91016s AOT)
#     under /opt/disposabl-devices so /home/user stays lean for user files only.
#
# Never shares the snapshot publicly (Apple's simulator runtime stays private to the Boat account).
set -euo pipefail

snapshot_name=${BOAT_DEVICE_SNAPSHOT:-disposabl-devices}
machine_type=${BOAT_MACHINE_TYPE:-large}
script_dir=$(cd "$(dirname "$0")" && pwd)

if [[ ${1:-} == prepare ]]; then
  bun_version=${2:-1.4.5}
  t0=$SECONDS
  echo "==> Installing OS packages + Bun $bun_version"
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -yqq --no-install-recommends \
    openjdk-21-jdk-headless unzip zstd python3 python3-pil python3-dnspython curl openssl jq \
    mesa-vulkan-drivers ffmpeg clang cmake ninja-build git libboost-dev >/dev/null
  if [[ "$(bun --version 2>/dev/null || true)" != "$bun_version" ]]; then
    export BUN_INSTALL="$HOME/.local"
    curl -fsSL --retry 3 https://bun.sh/install | bash -s "bun-v$bun_version" >/dev/null
  fi

  sudo mkdir -p /opt/disposabl-devices/android /opt/disposabl-devices/agent-sim /opt/disposabl-devices/x86sim-data /opt/disposabl-devices/x86sim-seed /opt/disposabl-devices/shader-cache /opt/disposabl-devices/bin
  sudo chown -R "$(id -u):$(id -g)" /opt/disposabl-devices

  echo "==> Downloading agent-sim v0.1.0, x86sim 0.5.2, and Android SDK (API 36 x86_64) in parallel"
  (
    stage=$(mktemp -d)
    trap 'rm -rf -- "$stage"' EXIT
    curl -fsSL --retry 3 'https://github.com/Developing-Gamer/agent-sim/releases/download/v0.1.0/agent-sim-x86_64-linux.tar.gz' -o "$stage/agent-sim.tar.gz"
    printf '%s  %s\n' 7417da971cc120250caca7ca611fe7540e923bb0a3a0ce595b99d01e5a7f7359 "$stage/agent-sim.tar.gz" | sha256sum -c -
    tar -xzf "$stage/agent-sim.tar.gz" --no-same-owner --strip-components=1 -C /opt/disposabl-devices/agent-sim
    curl -fsSL --retry 3 'https://github.com/x86sim/x86sim/releases/download/v0.5.2/x86sim-0.5.2-x86_64.AppImage' -o "$stage/x86sim.AppImage"
    chmod +x "$stage/x86sim.AppImage"
    (cd "$stage" && ./x86sim.AppImage --appimage-extract >/dev/null)
    mkdir -p /opt/disposabl-devices/agent-sim-home
    rm -rf /opt/disposabl-devices/agent-sim-home/x86sim-0.5.2
    mv "$stage/squashfs-root" /opt/disposabl-devices/agent-sim-home/x86sim-0.5.2
  ) & p_ios_dl=$!

  (
    export ANDROID_HOME=/opt/disposabl-devices/android/sdk
    export ANDROID_SDK_ROOT="$ANDROID_HOME"
    export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
    export PATH="$JAVA_HOME/bin:$PATH"
    stage=$(mktemp -d)
    trap 'rm -rf -- "$stage"' EXIT
    curl -fsSL --retry 3 'https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip' -o "$stage/tools.zip"
    printf '%s  %s\n' e025545c62a8e64c7559119566a569fb1dec5f60 "$stage/tools.zip" | sha1sum -c -
    unzip -q "$stage/tools.zip" -d "$stage"
    mkdir -p "$ANDROID_HOME/cmdline-tools"
    mv -T "$stage/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
    (set +o pipefail; yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$ANDROID_HOME" --licenses >/dev/null)
    "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$ANDROID_HOME" 'platform-tools' 'emulator' 'system-images;android-36;default;x86_64'
  ) & p_and_dl=$!

  wait "$p_ios_dl"
  wait "$p_and_dl"

  echo "==> Creating clean Android Quick Boot AVD..."
  (
    export ANDROID_HOME=/opt/disposabl-devices/android/sdk
    export ANDROID_SDK_ROOT="$ANDROID_HOME"
    export ANDROID_AVD_HOME=/opt/disposabl-devices/android/avd
    export ANDROID_USER_HOME=/opt/disposabl-devices/android/user
    export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
    export PATH="$JAVA_HOME/bin:$PATH"
    adb="$ANDROID_HOME/platform-tools/adb"
    mkdir -p "$ANDROID_AVD_HOME/disposabl_android.avd" "$ANDROID_USER_HOME"
    cat > "$ANDROID_AVD_HOME/disposabl_android.avd/config.ini" <<'INI'
AvdId=disposabl_android
avd.ini.displayname=Disposabl Android
abi.type=x86_64
tag.id=default
tag.display=Default
image.sysdir.1=system-images/android-36/default/x86_64/
PlayStore.enabled=false
disk.dataPartition.size=2G
hw.cpu.arch=x86_64
hw.cpu.ncore=4
hw.ramSize=2048
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
fastboot.forceColdBoot=no
fastboot.forceFastBoot=yes
INI
    printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-36\n' "$ANDROID_AVD_HOME/disposabl_android.avd" > "$ANDROID_AVD_HOME/disposabl_android.ini"
    nohup "$ANDROID_HOME/emulator/emulator" @disposabl_android -port 5558 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-load </dev/null >/tmp/android-cold.log 2>&1 &
    pid=$!
    for _ in $(seq 1 120); do
      if [[ $(timeout 5 "$adb" -s emulator-5558 shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]] &&
         timeout 5 "$adb" -s emulator-5558 shell cmd package path android 2>/dev/null | grep -q '^package:'; then
        break
      fi
      kill -0 "$pid" 2>/dev/null || { tail -n 40 /tmp/android-cold.log >&2; exit 1; }
      sleep 2
    done
    sleep 8
    "$adb" -s emulator-5558 shell settings put global window_animation_scale 0
    "$adb" -s emulator-5558 shell settings put global transition_animation_scale 0
    "$adb" -s emulator-5558 shell settings put global animator_duration_scale 0
    "$adb" -s emulator-5558 shell wm dismiss-keyguard || true
    sleep 2
    "$adb" -s emulator-5558 emu kill
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 1; done
    "$adb" kill-server || true
    test -s "$ANDROID_AVD_HOME/disposabl_android.avd/snapshots/default_boot/ram.bin"
  )

  echo "==> Patching phone.sh for /opt/disposabl-devices + /var/tmp cache paths..."
  python3 - /opt/disposabl-devices/agent-sim/scripts/phone.sh <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
src = p.read_text()
src = src.replace("RINGS=$HOME/.cache/x86sim/rings", "RINGS=${XDG_CACHE_HOME:-$HOME/.cache}/x86sim/rings")
src = src.replace("PENV=${X86SIM_SCRATCH:-$HOME/.cache/x86sim}/a64-penv", "PENV=${X86SIM_SCRATCH:-${XDG_CACHE_HOME:-$HOME/.cache}/x86sim}/a64-penv")
src = src.replace("local pre=$HOME/.cache/x86sim/a64prefix-$DEVICE", "local pre=${XDG_CACHE_HOME:-$HOME/.cache}/x86sim/a64prefix-$DEVICE")
src = src.replace(
    'X86SIM_* | A64_* | LP_* | VK_* | MESA_* | SIMFB_*) passthrough+=(--setenv="$name") ;;',
    'X86SIM_* | A64_* | LP_* | VK_* | MESA_* | SIMFB_* | XDG_DATA_HOME | XDG_CACHE_HOME | AGENT_SIM_HOME) passthrough+=(--setenv="$name") ;;',
)
p.write_text(src)
PY
  bash -n /opt/disposabl-devices/agent-sim/scripts/phone.sh

  echo "==> Running agent-sim setup-vm.sh for iPhone Duo (24B91016s) under /opt/disposabl-devices..."
  export AGENT_SIM_HOME=/opt/disposabl-devices/agent-sim-home
  export AGENT_SIM_SCRIPTS=/opt/disposabl-devices/agent-sim/scripts
  export XDG_DATA_HOME=/opt/disposabl-devices/x86sim-data
  export X86SIM_DH=/opt/disposabl-devices/x86sim-data/x86sim
  export XDG_CACHE_HOME="/var/tmp/disposabl-devices-$(id -u)/xdg-cache"
  export X86SIM_SCRATCH="$XDG_CACHE_HOME/x86sim"
  export X86SIM_VERSION=0.5.2
  export RUNTIME_BUILD=24B91016s
  export DEVICE=disposabl-duo
  export MODEL='iPhone Duo'
  export FIDELITY=fast
  export A64_DPREFIX="/var/tmp/disposabl-ios-$(id -u)"
  export LP_NUM_THREADS=4
  mkdir -p "$XDG_CACHE_HOME"
  bash /opt/disposabl-devices/agent-sim/scripts/setup-vm.sh

  echo "==> Preserving AOT image and warm shader caches outside ~/.cache..."
  mkdir -p /opt/disposabl-devices/x86sim-seed/jc-24B91016s /opt/disposabl-devices/x86sim-seed/metal-framework-extract
  cp -a "$X86SIM_SCRATCH/jc-24B91016s"/*.aot* /opt/disposabl-devices/x86sim-seed/jc-24B91016s/
  cp -a "$X86SIM_SCRATCH/metal-framework-extract"/. /opt/disposabl-devices/x86sim-seed/metal-framework-extract/
  for d in mesa_shader_cache metal2vulkan; do
    if [[ -d "$XDG_CACHE_HOME/$d" ]]; then
      rm -rf "/opt/disposabl-devices/shader-cache/$d"
      cp -a "$XDG_CACHE_HOME/$d" "/opt/disposabl-devices/shader-cache/$d"
    fi
  done

  echo "==> Pruning raw Apple bundle DMG and C++ build artifacts..."
  rm -rf /opt/disposabl-devices/x86sim-data/x86sim/runtimes/ios-27.2-24B91016s-arm64/bundle
  rm -rf /opt/disposabl-devices/agent-sim-home/src /opt/disposabl-devices/agent-sim-home/build
  rm -rf /opt/disposabl-devices/x86sim-data/x86sim/var/run*
  sudo -n rm -rf /var/tmp/disposabl-devices-* /var/tmp/disposabl-ios-* /tmp/android-cold.log "$HOME/.cache/x86sim" "$HOME/.cache/disposabl-devices"

  echo "==> Installing /opt/disposabl-devices/bin/disposabl-device..."
  cat > /opt/disposabl-devices/bin/disposabl-device <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
ANDROID_SDK=/opt/disposabl-devices/android/sdk
ANDROID_AVD_BASE=/opt/disposabl-devices/android/avd
ANDROID_USER_BASE=/opt/disposabl-devices/android/user
AGENT_SIM_DIR=/opt/disposabl-devices/agent-sim
AGENT_SIM_HOME_DIR=/opt/disposabl-devices/agent-sim-home
X86SIM_XDG_DATA=/opt/disposabl-devices/x86sim-data
X86SIM_SEED=/opt/disposabl-devices/x86sim-seed
SHADER_SEED=/opt/disposabl-devices/shader-cache
ANDROID_NAME=disposabl_android
ANDROID_PORT=5558
ANDROID_SERIAL="emulator-${ANDROID_PORT}"
IOS_DEVICE=disposabl-duo
IOS_RUNTIME_BUILD=24B91016s
CACHE_ROOT="/var/tmp/disposabl-devices-$(id -u)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
android_env() {
  export ANDROID_HOME="$ANDROID_SDK" ANDROID_SDK_ROOT="$ANDROID_SDK"
  export ANDROID_AVD_HOME="$ANDROID_AVD_BASE" ANDROID_USER_HOME="$CACHE_ROOT/android/user"
  export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
  export PATH="$JAVA_HOME/bin:$ANDROID_SDK/platform-tools:$PATH"
}
ios_env() {
  export AGENT_SIM_HOME="$AGENT_SIM_HOME_DIR" AGENT_SIM_SCRIPTS="$AGENT_SIM_DIR/scripts"
  export XDG_DATA_HOME="$X86SIM_XDG_DATA" X86SIM_DH="$X86SIM_XDG_DATA/x86sim"
  export XDG_CACHE_HOME="$CACHE_ROOT/xdg-cache" X86SIM_SCRATCH="$XDG_CACHE_HOME/x86sim"
  export A64_DPREFIX="/var/tmp/disposabl-ios-$(id -u)" LP_NUM_THREADS="${LP_NUM_THREADS:-4}" X86SIM_VERSION=0.5.2
}
android_ready() {
  android_env
  local adb="$ANDROID_SDK/platform-tools/adb"
  [[ -x "$adb" ]] &&
    [[ $(timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]] &&
    timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell cmd package path android 2>/dev/null | grep -q '^package:'
}
android_start() {
  android_env
  [[ -x "$ANDROID_SDK/emulator/emulator" ]] || { echo "Android emulator not preinstalled." >&2; return 1; }
  [[ -r /dev/kvm && -w /dev/kvm ]] || { echo "Android requires /dev/kvm." >&2; return 1; }
  local state="$CACHE_ROOT/android"
  mkdir -p "$state" "$ANDROID_USER_HOME"
  (
    exec 9>"$state/start.lock"
    flock 9
    if android_ready; then echo "$ANDROID_SERIAL ready"; exit 0; fi
    if [[ ! -f "$ANDROID_USER_HOME/adbkey" && -f "$ANDROID_USER_BASE/adbkey" ]]; then
      cp -a "$ANDROID_USER_BASE/." "$ANDROID_USER_HOME/"
    fi
    local adb="$ANDROID_SDK/platform-tools/adb" pid
    pid=$(cat "$state/emulator.pid" 2>/dev/null || true)
    if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
      "$adb" start-server >/dev/null 2>&1 9>&- || true
      nohup "$ANDROID_SDK/emulator/emulator" "@$ANDROID_NAME" -port "$ANDROID_PORT" \
        -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save -read-only \
        </dev/null >"$state/emulator.log" 2>&1 9>&- &
      echo "$!" > "$state/emulator.pid"
    fi
    for ((i = 0; i < 90; i++)); do
      if android_ready; then echo "$ANDROID_SERIAL ready"; exit 0; fi
      kill -0 "$(cat "$state/emulator.pid" 2>/dev/null || echo 0)" 2>/dev/null || break
      sleep 1
    done
    echo "Android emulator did not become ready. See $state/emulator.log." >&2; exit 1
  )
}
ios_seed_caches() {
  ios_env
  mkdir -p "$XDG_CACHE_HOME/x86sim/jc-${IOS_RUNTIME_BUILD}" "$XDG_CACHE_HOME/x86sim/metal-framework-extract"
  for f in "$X86SIM_SEED/jc-${IOS_RUNTIME_BUILD}"/*; do
    [[ -e "$f" ]] && ln -sfn "$f" "$XDG_CACHE_HOME/x86sim/jc-${IOS_RUNTIME_BUILD}/$(basename "$f")"
  done
  if [[ -d "$X86SIM_SEED/metal-framework-extract" && -z "$(ls -A "$XDG_CACHE_HOME/x86sim/metal-framework-extract" 2>/dev/null || true)" ]]; then
    cp -a "$X86SIM_SEED/metal-framework-extract/." "$XDG_CACHE_HOME/x86sim/metal-framework-extract/"
  fi
  for d in mesa_shader_cache metal2vulkan; do
    [[ -d "$SHADER_SEED/$d" && ! -d "$XDG_CACHE_HOME/$d" ]] && cp -a "$SHADER_SEED/$d" "$XDG_CACHE_HOME/$d"
  done
}
ios_start() {
  ios_env
  [[ -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || { echo "iPhone Duo not preinstalled." >&2; return 1; }
  local state="$CACHE_ROOT/iphone-duo"
  mkdir -p "$state"
  (
    exec 9>"$state/start.lock"
    flock 9
    local waited=0
    while [[ $(findmnt -n -o SOURCE -T /opt/disposabl-devices 2>/dev/null | tr '\n' ',') == *lazyfs* ]]; do
      (( waited < 300 )) || { echo "Timed out waiting for /opt/disposabl-devices hydration." >&2; exit 1; }
      sleep 2; waited=$((waited + 2))
    done
    ios_seed_caches
    if ! systemctl --user is-active --quiet "agent-sim-phone-$IOS_DEVICE"; then
      bash "$AGENT_SIM_DIR/scripts/phone.sh" start "$IOS_DEVICE" 9>&-
    fi
    TIMEOUT="${DISPOSABL_IOS_WAIT_TIMEOUT:-120}" bash "$AGENT_SIM_DIR/scripts/phone.sh" wait "$IOS_DEVICE" 9>&-
  )
}
case "${1:-}" in
  start) android_start; ios_start ;;
  start-bg)
    mkdir -p "$CACHE_ROOT"
    [[ ! -x "$ANDROID_SDK/emulator/emulator" ]] || nohup "$0" android start >"$CACHE_ROOT/android-boot.log" 2>&1 </dev/null &
    [[ ! -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || nohup "$0" iphone-duo start >"$CACHE_ROOT/ios-boot.log" 2>&1 </dev/null & ;;
  stop)
    android_env; "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" emu kill >/dev/null 2>&1 || true
    rm -f "$CACHE_ROOT/android/emulator.pid"
    ios_env; systemctl --user stop "agent-sim-phone-$IOS_DEVICE" 2>/dev/null || true ;;
  status)
    android_ready && echo "android: $ANDROID_SERIAL ready" || echo "android: stopped"
    ios_env; echo -n "iphone-duo: "; bash "$AGENT_SIM_DIR/scripts/phone.sh" status "$IOS_DEVICE" || true ;;
  android)
    action=${2:-start}; shift "$(( $# >= 2 ? 2 : 1 ))"
    case "$action" in
      cache) [[ -x "$ANDROID_SDK/emulator/emulator" ]] ;;
      start) android_start ;;
      stop) android_env; "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" emu kill >/dev/null 2>&1 || true ;;
      status) android_ready && echo "$ANDROID_SERIAL ready" ;;
      adb) android_env; [[ -f "$ANDROID_USER_HOME/adbkey" || ! -f "$ANDROID_USER_BASE/adbkey" ]] || { mkdir -p "$ANDROID_USER_HOME"; cp -a "$ANDROID_USER_BASE/." "$ANDROID_USER_HOME/"; }; exec "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" "$@" ;;
      *) exit 2 ;;
    esac ;;
  iphone-duo)
    action=${2:-start}; shift "$(( $# >= 2 ? 2 : 1 ))"
    case "$action" in
      cache) [[ -x "$AGENT_SIM_DIR/bin/agent-sim" ]] ;;
      start) ios_start ;;
      stop) ios_env; systemctl --user stop "agent-sim-phone-$IOS_DEVICE" 2>/dev/null || true ;;
      status) ios_env; exec bash "$AGENT_SIM_DIR/scripts/phone.sh" status "$IOS_DEVICE" ;;
      sim) ios_seed_caches; exec "$AGENT_SIM_DIR/bin/agent-sim" --device "$IOS_DEVICE" "$@" ;;
      *) exit 2 ;;
    esac ;;
  *) echo "Usage: disposabl-device <start|start-bg|stop|status|android|iphone-duo> ..." >&2; exit 2 ;;
esac
LAUNCHER
  chmod 755 /opt/disposabl-devices/bin/disposabl-device
  sudo -n ln -sfn /opt/disposabl-devices/bin/disposabl-device /usr/local/bin/disposabl-device
  bash -n /opt/disposabl-devices/bin/disposabl-device

  echo "==> Smoke-testing both devices before snapshot..."
  disposabl-device start
  disposabl-device iphone-duo sim snapshot | head -n 5
  disposabl-device stop
  sleep 2
  sudo -n rm -rf /var/tmp/disposabl-devices-* /var/tmp/disposabl-ios-* "$HOME/.cache/x86sim" "$HOME/.cache/disposabl-devices"
  echo "==> Boat device snapshot prepared in $((SECONDS - t0))s!"
  exit 0
fi

if [[ -n ${BOAT_API_KEY:-} ]]; then
  printf '%s\n' "$BOAT_API_KEY" | boat login --key-stdin
fi
bun_version=${BUN_VERSION:-1.4.5}
producer=""
trap 'if [[ -n $producer ]]; then boat stop "$producer" >&2 || true; fi' EXIT
ready_id() {
  jq -ers 'map(select(.event == "ready") | .id) | first // error("Boat did not become ready")'
}
wait_for() {
  local id=$1 predicate=$2 deadline=$((SECONDS + 900)) state
  while (( SECONDS < deadline )); do
    state=$(boat info "$id" --json)
    if jq -e "$predicate" <<<"$state" >/dev/null; then return; fi
    sleep 3
  done
  echo "Boat timeout waiting for $predicate on $id" >&2
  return 1
}

producer=$(boat new --type "$machine_type" --no-env --ttl 7200 --name disposabl-devices-producer --json \
  --file "/tmp/boat-devices.sh=$script_dir/boat-devices.sh" | ready_id)
wait_for "$producer" '.sandbox.hydrated == true'
boat exec --timeout 3600 --stream "$producer" -- bash /tmp/boat-devices.sh prepare "$bun_version"
boat stop "$producer"
wait_for "$producer" '.sandbox.state == "stopped" and .sandbox.stop.status == "completed" and .sandbox.holdsCreatorLogins == false'
boat snapshot "$producer" "$snapshot_name"
producer=""
echo "Saved private Boat device snapshot '$snapshot_name'."
