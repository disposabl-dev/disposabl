export const DEFAULT_DEVICE_SNAPSHOT = "disposabl-devices";

export const deviceLauncher = `#!/usr/bin/env bash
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
ANDROID_SERIAL="emulator-\${ANDROID_PORT}"
IOS_DEVICE=disposabl-duo
IOS_RUNTIME_BUILD=24B91016s
CACHE_ROOT="/var/tmp/disposabl-devices-$(id -u)"

export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="\${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"

android_env() {
  export ANDROID_HOME="$ANDROID_SDK"
  export ANDROID_SDK_ROOT="$ANDROID_SDK"
  export ANDROID_AVD_HOME="$ANDROID_AVD_BASE"
  export ANDROID_USER_HOME="$CACHE_ROOT/android/user"
  export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
  export PATH="$JAVA_HOME/bin:$ANDROID_SDK/platform-tools:$PATH"
}

ios_env() {
  export AGENT_SIM_HOME="$AGENT_SIM_HOME_DIR"
  export AGENT_SIM_SCRIPTS="$AGENT_SIM_DIR/scripts"
  export XDG_DATA_HOME="$X86SIM_XDG_DATA"
  export X86SIM_DH="$X86SIM_XDG_DATA/x86sim"
  export XDG_CACHE_HOME="$CACHE_ROOT/xdg-cache"
  export X86SIM_SCRATCH="$XDG_CACHE_HOME/x86sim"
  export A64_DPREFIX="/var/tmp/disposabl-ios-$(id -u)"
  export LP_NUM_THREADS="\${LP_NUM_THREADS:-4}"
  export X86SIM_VERSION=0.5.2
}

android_ready() {
  android_env
  local adb="$ANDROID_SDK/platform-tools/adb"
  [[ -x "$adb" ]] &&
    [[ $(timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d "\\r") == 1 ]] &&
    timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell cmd package path android 2>/dev/null | grep -q "^package:"
}

android_start() {
  android_env
  [[ -x "$ANDROID_SDK/emulator/emulator" ]] || { echo "Android emulator is not preinstalled in this sandbox." >&2; return 1; }
  [[ -r /dev/kvm && -w /dev/kvm ]] || { echo "Android requires an accessible /dev/kvm." >&2; return 1; }
  local state="$CACHE_ROOT/android"
  mkdir -p "$state" "$ANDROID_USER_HOME"
  (
    exec 9>"$state/start.lock"
    flock 9
    if android_ready; then
      echo "$ANDROID_SERIAL ready"
      exit 0
    fi
    if [[ ! -f "$ANDROID_USER_HOME/adbkey" && -f "$ANDROID_USER_BASE/adbkey" ]]; then
      cp -a "$ANDROID_USER_BASE/." "$ANDROID_USER_HOME/"
    fi
    local adb="$ANDROID_SDK/platform-tools/adb"
    local pid
    pid=$(cat "$state/emulator.pid" 2>/dev/null || true)
    if [[ -z "$pid" ]] || ! kill -0 "$pid" 2>/dev/null; then
      "$adb" start-server >/dev/null 2>&1 9>&- || true
      nohup "$ANDROID_SDK/emulator/emulator" "@$ANDROID_NAME" -port "$ANDROID_PORT" \\
        -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save -read-only \\
        </dev/null >"$state/emulator.log" 2>&1 9>&- &
      echo "$!" > "$state/emulator.pid"
    fi
    for ((i = 0; i < 90; i++)); do
      if android_ready; then
        echo "$ANDROID_SERIAL ready"
        exit 0
      fi
      if ! kill -0 "$(cat "$state/emulator.pid" 2>/dev/null || echo 0)" 2>/dev/null; then
        break
      fi
      sleep 1
    done
    echo "Android emulator did not become ready. See $state/emulator.log." >&2
    exit 1
  )
}

android_stop() {
  android_env
  "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" emu kill >/dev/null 2>&1 || true
  rm -f "$CACHE_ROOT/android/emulator.pid"
}

ios_seed_caches() {
  ios_env
  mkdir -p "$XDG_CACHE_HOME/x86sim/jc-\${IOS_RUNTIME_BUILD}" "$XDG_CACHE_HOME/x86sim/metal-framework-extract"
  if [[ -d "$X86SIM_SEED/jc-\${IOS_RUNTIME_BUILD}" ]]; then
    local f
    for f in "$X86SIM_SEED/jc-\${IOS_RUNTIME_BUILD}"/*; do
      [[ -e "$f" ]] || continue
      ln -sfn "$f" "$XDG_CACHE_HOME/x86sim/jc-\${IOS_RUNTIME_BUILD}/$(basename "$f")"
    done
  fi
  if [[ -d "$X86SIM_SEED/metal-framework-extract" && -z "$(ls -A "$XDG_CACHE_HOME/x86sim/metal-framework-extract" 2>/dev/null || true)" ]]; then
    cp -a "$X86SIM_SEED/metal-framework-extract/." "$XDG_CACHE_HOME/x86sim/metal-framework-extract/"
  fi
  local d
  for d in mesa_shader_cache metal2vulkan; do
    if [[ -d "$SHADER_SEED/$d" && ! -d "$XDG_CACHE_HOME/$d" ]]; then
      cp -a "$SHADER_SEED/$d" "$XDG_CACHE_HOME/$d"
    fi
  done
}

ios_start() {
  ios_env
  [[ -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || { echo "iPhone Duo is not preinstalled in this sandbox." >&2; return 1; }
  local state="$CACHE_ROOT/iphone-duo"
  mkdir -p "$state"
  (
    exec 9>"$state/start.lock"
    flock 9
    # Wait for Boat lazyfs->ext4 swap on /opt/disposabl-devices before launching Darling/x86sim.
    local waited=0
    while [[ $(findmnt -n -o SOURCE -T /opt/disposabl-devices 2>/dev/null | tr "\\n" ",") == *lazyfs* ]]; do
      (( waited < 300 )) || { echo "Timed out waiting for /opt/disposabl-devices hydration." >&2; exit 1; }
      sleep 2
      waited=$((waited + 2))
    done
    ios_seed_caches
    if ! systemctl --user is-active --quiet "agent-sim-phone-$IOS_DEVICE"; then
      bash "$AGENT_SIM_DIR/scripts/phone.sh" start "$IOS_DEVICE" 9>&-
    fi
    TIMEOUT="\${DISPOSABL_IOS_WAIT_TIMEOUT:-120}" bash "$AGENT_SIM_DIR/scripts/phone.sh" wait "$IOS_DEVICE" 9>&-
  )
}

ios_stop() {
  ios_env
  systemctl --user stop "agent-sim-phone-$IOS_DEVICE" 2>/dev/null || true
}

cmd=\${1:-}
case "$cmd" in
  start)
    android_start
    ios_start
    ;;
  start-bg)
    mkdir -p "$CACHE_ROOT"
    [[ ! -x "$ANDROID_SDK/emulator/emulator" ]] || nohup "$0" android start >"$CACHE_ROOT/android-boot.log" 2>&1 </dev/null &
    [[ ! -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || nohup "$0" iphone-duo start >"$CACHE_ROOT/ios-boot.log" 2>&1 </dev/null &
    ;;
  stop)
    android_stop
    ios_stop
    ;;
  status)
    android_ready && echo "android: $ANDROID_SERIAL ready" || echo "android: stopped"
    ios_env
    echo -n "iphone-duo: "
    if [[ -x "$AGENT_SIM_DIR/scripts/phone.sh" ]]; then
      bash "$AGENT_SIM_DIR/scripts/phone.sh" status "$IOS_DEVICE" || true
    else
      echo "unavailable"
    fi
    ;;
  android)
    action=\${2:-start}
    shift "$(( $# >= 2 ? 2 : 1 ))"
    case "$action" in
      cache) [[ -x "$ANDROID_SDK/emulator/emulator" ]] ;;
      start) android_start ;;
      stop) android_stop ;;
      status) android_ready && echo "$ANDROID_SERIAL ready" ;;
      adb)
        android_env
        if [[ ! -f "$ANDROID_USER_HOME/adbkey" && -f "$ANDROID_USER_BASE/adbkey" ]]; then
          mkdir -p "$ANDROID_USER_HOME"
          cp -a "$ANDROID_USER_BASE/." "$ANDROID_USER_HOME/"
        fi
        exec "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" "$@"
        ;;
      *) echo "Usage: disposabl-device android start|stop|status|adb [args...]" >&2; exit 2 ;;
    esac
    ;;
  iphone-duo)
    action=\${2:-start}
    shift "$(( $# >= 2 ? 2 : 1 ))"
    case "$action" in
      cache) [[ -x "$AGENT_SIM_DIR/bin/agent-sim" ]] ;;
      start) ios_start ;;
      stop) ios_stop ;;
      status) ios_env; exec bash "$AGENT_SIM_DIR/scripts/phone.sh" status "$IOS_DEVICE" ;;
      sim)
        ios_seed_caches
        exec "$AGENT_SIM_DIR/bin/agent-sim" --device "$IOS_DEVICE" "$@"
        ;;
      *) echo "Usage: disposabl-device iphone-duo start|stop|status|sim [args...]" >&2; exit 2 ;;
    esac
    ;;
  *)
    echo "Usage: disposabl-device <start|start-bg|stop|status|android|iphone-duo> ..." >&2
    exit 2
    ;;
esac
`;

export const deviceSetupScript = `#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/disposabl-device" <<'DISPOSABL_DEVICE_LAUNCHER_EOF'
${deviceLauncher}DISPOSABL_DEVICE_LAUNCHER_EOF
chmod 755 "$HOME/.local/bin/disposabl-device"
"$HOME/.local/bin/disposabl-device" start-bg
`;
