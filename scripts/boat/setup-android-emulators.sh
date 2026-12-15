#!/usr/bin/env bash
# Boat per-sandbox setup file (--setup-file) for 2 fast-booting Android 17 emulators
# Target machine: Boat `large` (8 vCPU, 16 GB RAM, 111 GB disk, Ubuntu 24.04, /dev/kvm)
#
# Architecture (proven via live Boat benchmarks):
#   - Uses Android 17.2 (`system-images;android-37.2;google_apis_ps16k;x86_64`) in
#     `/opt/android-sdk` (hydrated eagerly by Boat alongside system files).
#   - Default `EMU_BOOT_MODE=warm-userdata` + `EMU_SHARED_AVD=1`:
#     1. Pre-warms ONE shared AVD (`emu1`) once (dexopt, settings, animations off,
#        keyguard dismissed, ADB keys persisted in `userdata`), then deletes `snapshots/`.
#     2. Both `android-emulator@1` (port 5554) and `android-emulator@2` (port 5556)
#        boot from that single `~1.0 GB` read-only base AVD with `-read-only -no-snapshot`.
#        QEMU gives each instance an isolated writable Copy-on-Write overlay in `/tmp`,
#        avoiding 4.8 GB of Quick Boot `ram.bin` transfer, cutting AVD snapshot size
#        in half, and eliminating dirty `qcow2` writes on `boat stop`.
#     3. Enables Linux KSM (`/sys/kernel/mm/ksm/run=1`) to deduplicate identical
#        Android 17 kernel/ART/framework RAM pages across both KVM instances.
#   - Override `EMU_SHARED_AVD=0` if you want separate writable AVDs that persist
#     installed APKs across >10-min cold-resumes, or `EMU_BOOT_MODE=snapshot` for
#     Quick Boot `ram.bin` snapshots.
#
# Usage (direct):
#   boat new --name my-android --type large --setup-file scripts/boat/setup-android-emulators.sh
#
# Usage (recommended for fastest cold starts):
#   scripts/boat/android-sandbox.sh build-template android-dual-emu
#   scripts/boat/android-sandbox.sh create my-android

set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
export HOME="${HOME:-/home/user}"

# ---------------------------------------------------------------------------
# Configurable parameters (override via `boat new --env KEY=VALUE`)
# ---------------------------------------------------------------------------
ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
ANDROID_USER_HOME="${ANDROID_USER_HOME:-$HOME/.android}"
CMDLINE_TOOLS_BUILD="${CMDLINE_TOOLS_BUILD:-17093898}"
ANDROID_SYSTEM_IMAGE="${ANDROID_SYSTEM_IMAGE:-system-images;android-37.2;google_apis_ps16k;x86_64}"
EMU_DEVICE="${EMU_DEVICE:-pixel_6}"
EMU_GPU="${EMU_GPU:-swiftshader_indirect}"
EMU_RAM_MB="${EMU_RAM_MB:-2048}"
EMU_CORES="${EMU_CORES:-3}"
EMU_DATA_SIZE="${EMU_DATA_SIZE:-4096M}"
EMU_BOOT_MODE="${EMU_BOOT_MODE:-warm-userdata}"   # warm-userdata | snapshot
EMU_SHARED_AVD="${EMU_SHARED_AVD:-1}"             # 1 = single shared -read-only AVD (only with warm-userdata) | 0 = separate emu1/emu2
EMU_SNAPSHOT_NAME="${EMU_SNAPSHOT_NAME:-ready}"
EMU_PORT_1="${EMU_PORT_1:-5554}"
EMU_PORT_2="${EMU_PORT_2:-5556}"
EMU_BOOT_TIMEOUT="${EMU_BOOT_TIMEOUT:-240}"
SETUP_LOG="${SETUP_LOG:-$HOME/android-emu-setup.log}"

# Quick Boot snapshot mode requires separate AVDs (read-only disables file-backed snapshots)
if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
  EMU_SHARED_AVD="0"
fi

mkdir -p "$(dirname "$SETUP_LOG")"
exec > >(tee -a "$SETUP_LOG") 2>&1

log() {
  printf '[%s] %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" "$*"
}

log "=== Starting dual Android Emulator setup ==="
log "Config: mode=${EMU_BOOT_MODE} shared_avd=${EMU_SHARED_AVD} image=${ANDROID_SYSTEM_IMAGE} device=${EMU_DEVICE} gpu=${EMU_GPU} ram=${EMU_RAM_MB}MB cores=${EMU_CORES}"

# ---------------------------------------------------------------------------
# 1. Verify nested KVM availability & ensure persistent /dev/kvm access
# ---------------------------------------------------------------------------
if [[ ! -e /dev/kvm ]]; then
  log "ERROR: /dev/kvm is missing. KVM acceleration is required for fast Android emulators."
  exit 1
fi

sudo tee /etc/udev/rules.d/99-kvm.rules >/dev/null <<'EOF'
KERNEL=="kvm", GROUP="kvm", MODE="0666"
EOF
sudo usermod -aG kvm "$(whoami)" 2>/dev/null || true
sudo chmod 0666 /dev/kvm 2>/dev/null || true

# ---------------------------------------------------------------------------
# 2. Install OpenJDK 21 JDK + headless runtime libs required by Android Emulator & Gradle
# ---------------------------------------------------------------------------
log "Installing OpenJDK 21 JDK and headless emulator dependencies..."
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends \
  openjdk-21-jdk-headless \
  unzip \
  curl \
  ca-certificates \
  libpulse0 \
  libnss3 \
  libxcomposite1 \
  libxcursor1 \
  libxi6 \
  libxtst6 \
  libgl1 \
  libegl1 \
  libxkbcommon0
sudo rm -rf /var/lib/apt/lists/*

JAVA_HOME="/usr/lib/jvm/java-21-openjdk-amd64"
export JAVA_HOME

# ---------------------------------------------------------------------------
# 3. Install Android SDK cmdline-tools, platform-tools, emulator, system image
#    Stored in /opt/android-sdk (persisted across Boat snapshots & restored eagerly)
# ---------------------------------------------------------------------------
sudo mkdir -p "$ANDROID_HOME"
sudo chown -R "$(id -u):$(id -g)" "$ANDROID_HOME"
mkdir -p "$ANDROID_USER_HOME/avd"

if [[ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]]; then
  log "Downloading Android commandlinetools (${CMDLINE_TOOLS_BUILD})..."
  tmp_zip="/tmp/cmdline-tools-${CMDLINE_TOOLS_BUILD}.zip"
  curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_BUILD}_latest.zip" -o "$tmp_zip"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest" "$ANDROID_HOME/cmdline-tools/cmdline-tools"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  unzip -q "$tmp_zip" -d "$ANDROID_HOME/cmdline-tools"
  mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -f "$tmp_zip"
fi

export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export ANDROID_USER_HOME
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"

log "Accepting Android SDK licenses and installing emulator packages..."
# Avoid SIGPIPE failure under `set -o pipefail` when `sdkmanager` closes stdin early.
set +o pipefail
yes | sdkmanager --sdk_root="$ANDROID_HOME" --licenses >/dev/null
set -o pipefail

sdkmanager --sdk_root="$ANDROID_HOME" \
  "cmdline-tools;22.0" \
  "platforms;android-37.0" \
  "build-tools;37.0.0" \
  "ndk;27.1.12297006" \
  "platform-tools" \
  "emulator" \
  "$ANDROID_SYSTEM_IMAGE"

# ---------------------------------------------------------------------------
# 3b. Install One CLI (OneStack) and @disposabl/cli globally
# ---------------------------------------------------------------------------
log "Installing One CLI (OneStack) and @disposabl/cli..."
curl -fsSL https://onestack.dev/install.sh | ONE_NO_MODIFY_PATH=1 sh
if [[ -x "$HOME/.local/bin/one" ]]; then
  sudo ln -sf "$HOME/.local/bin/one" /usr/local/bin/one
  NODE_BIN_DIR="$(dirname "$(command -v node)")"
  if [[ -n "$NODE_BIN_DIR" && -d "$NODE_BIN_DIR" ]]; then
    sudo ln -sf "$HOME/.local/bin/one" "$NODE_BIN_DIR/one"
  fi
fi
npm install -g @disposabl/cli@latest || sudo npm install -g @disposabl/cli@latest

# ---------------------------------------------------------------------------
# 4. Persist environment variables and symlinks for all shells & `boat exec`
# ---------------------------------------------------------------------------
sudo tee /etc/profile.d/android-sdk.sh >/dev/null <<EOF
export JAVA_HOME="${JAVA_HOME}"
export ANDROID_HOME="${ANDROID_HOME}"
export ANDROID_SDK_ROOT="${ANDROID_HOME}"
export ANDROID_USER_HOME="${ANDROID_USER_HOME}"
export ANDROID_AVD_HOME="${ANDROID_USER_HOME}/avd"
export PATH="\$ANDROID_HOME/platform-tools:\$ANDROID_HOME/emulator:\$ANDROID_HOME/cmdline-tools/latest/bin:\$PATH"
EOF
sudo chmod 0644 /etc/profile.d/android-sdk.sh

sudo ln -sf "$ANDROID_HOME/platform-tools/adb" /usr/local/bin/adb
sudo ln -sf "$ANDROID_HOME/emulator/emulator" /usr/local/bin/emulator
sudo ln -sf "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" /usr/local/bin/avdmanager
sudo ln -sf "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" /usr/local/bin/sdkmanager

if ! grep -q '/etc/profile.d/android-sdk.sh' "$HOME/.bashrc" 2>/dev/null; then
  printf '\n[ -f /etc/profile.d/android-sdk.sh ] && source /etc/profile.d/android-sdk.sh\n' >> "$HOME/.bashrc"
fi

sudo tee /etc/default/android-emulators >/dev/null <<EOF
JAVA_HOME=${JAVA_HOME}
ANDROID_HOME=${ANDROID_HOME}
ANDROID_SDK_ROOT=${ANDROID_HOME}
ANDROID_USER_HOME=${ANDROID_USER_HOME}
ANDROID_AVD_HOME=${ANDROID_USER_HOME}/avd
EMU_GPU=${EMU_GPU}
EMU_RAM_MB=${EMU_RAM_MB}
EMU_CORES=${EMU_CORES}
EMU_BOOT_MODE=${EMU_BOOT_MODE}
EMU_SHARED_AVD=${EMU_SHARED_AVD}
EMU_SNAPSHOT_NAME=${EMU_SNAPSHOT_NAME}
EMU_PORT_1=${EMU_PORT_1}
EMU_PORT_2=${EMU_PORT_2}
EOF
sudo chmod 0644 /etc/default/android-emulators

cat > "$ANDROID_USER_HOME/.boatignore" <<'EOF'
*.lock
EOF

# ---------------------------------------------------------------------------
# 5. Create AVD(s) with deterministic config.ini
# ---------------------------------------------------------------------------
set_ini_key() {
  local file="$1" key="$2" val="$3"
  if grep -qE "^${key}=" "$file" 2>/dev/null; then
    sed -i "s|^${key}=.*|${key}=${val}|" "$file"
  else
    printf '%s=%s\n' "$key" "$val" >> "$file"
  fi
}

create_avd() {
  local name="$1"
  local avd_dir="$ANDROID_USER_HOME/avd/${name}.avd"
  local cfg="$avd_dir/config.ini"

  if [[ ! -d "$avd_dir" ]]; then
    log "Creating AVD ${name} (${EMU_DEVICE}, ${ANDROID_SYSTEM_IMAGE})..."
    echo "no" | avdmanager create avd \
      --force \
      --name "$name" \
      --package "$ANDROID_SYSTEM_IMAGE" \
      --device "$EMU_DEVICE"
  fi

  set_ini_key "$cfg" "hw.ramSize" "$EMU_RAM_MB"
  set_ini_key "$cfg" "hw.cpu.ncore" "$EMU_CORES"
  set_ini_key "$cfg" "disk.dataPartition.size" "$EMU_DATA_SIZE"
  set_ini_key "$cfg" "hw.keyboard" "yes"
  set_ini_key "$cfg" "hw.gpu.enabled" "yes"
  set_ini_key "$cfg" "hw.gpu.mode" "$EMU_GPU"
  set_ini_key "$cfg" "hw.audioInput" "no"
  set_ini_key "$cfg" "hw.audioOutput" "no"
  set_ini_key "$cfg" "hw.camera.back" "none"
  set_ini_key "$cfg" "hw.camera.front" "none"
  if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
    set_ini_key "$cfg" "fastboot.forceColdBoot" "no"
    set_ini_key "$cfg" "fastboot.forceFastBoot" "yes"
    set_ini_key "$cfg" "fastboot.chosenSnapshotFile" "$EMU_SNAPSHOT_NAME"
  else
    set_ini_key "$cfg" "fastboot.forceColdBoot" "yes"
    set_ini_key "$cfg" "fastboot.forceFastBoot" "no"
  fi
}

create_avd "emu1"
if [[ "$EMU_SHARED_AVD" == "0" ]]; then
  create_avd "emu2"
fi

# ---------------------------------------------------------------------------
# 6. Install unified runner (`/usr/local/bin/android-emu-run`) and readiness
#    helper (`/usr/local/bin/wait-for-emulators`)
# ---------------------------------------------------------------------------
sudo tee /usr/local/bin/android-emu-run >/dev/null <<'SCRIPT'
#!/usr/bin/env bash
# Unified launcher for Android Emulator instances (both --bake and systemd runtime).
set -euo pipefail

# shellcheck source=/dev/null
source /etc/default/android-emulators

export HOME="${HOME:-/home/user}"
export ANDROID_HOME ANDROID_SDK_ROOT ANDROID_USER_HOME ANDROID_AVD_HOME JAVA_HOME
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

MODE="run"
if [[ "${1:-}" == "--bake" ]]; then
  MODE="bake"
  shift
fi

INSTANCE="${1:-}"
case "$INSTANCE" in
  1) AVD_NAME="emu1"; PORT="$EMU_PORT_1" ;;
  2)
    if [[ "${EMU_SHARED_AVD:-1}" == "1" ]]; then
      AVD_NAME="emu1"
    else
      AVD_NAME="emu2"
    fi
    PORT="$EMU_PORT_2"
    ;;
  *)
    echo "Usage: android-emu-run [--bake] <1|2>" >&2
    exit 2
    ;;
esac

AVD_DIR="$ANDROID_USER_HOME/avd/${AVD_NAME}.avd"
SERIAL="emulator-${PORT}"
EMULATOR_BIN="$ANDROID_HOME/emulator/emulator"
ADB_BIN="$ANDROID_HOME/platform-tools/adb"

if [[ -e /dev/kvm && ! -w /dev/kvm ]]; then
  sudo chmod 0666 /dev/kvm 2>/dev/null || true
fi

# Only wipe locks in bake mode or non-shared mode (in shared -read-only mode
# instance 1 & 2 share AVD_DIR concurrently without conflicting locks)
if [[ "$MODE" == "bake" || "${EMU_SHARED_AVD:-1}" != "1" ]]; then
  rm -rf "$AVD_DIR"/*.lock
fi

COMMON_FLAGS=(
  -avd "$AVD_NAME"
  -port "$PORT"
  -no-window
  -no-audio
  -no-boot-anim
  -no-metrics
  -accel on
  -gpu "$EMU_GPU"
  -cores "$EMU_CORES"
  -memory "$EMU_RAM_MB"
  -camera-back none
  -camera-front none
)

if [[ "$MODE" == "bake" ]]; then
  TIMEOUT="${EMU_BOOT_TIMEOUT:-240}"
  echo "[bake:${AVD_NAME}] Pre-warming AVD on port ${PORT} (mode=${EMU_BOOT_MODE})..."

  rm -rf "$AVD_DIR/snapshots"

  if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
    "$EMULATOR_BIN" "${COMMON_FLAGS[@]}" -no-snapshot-load &
  else
    "$EMULATOR_BIN" "${COMMON_FLAGS[@]}" -no-snapshot &
  fi
  EMU_PID=$!

  cleanup_on_err() {
    if kill -0 "$EMU_PID" 2>/dev/null; then
      "$ADB_BIN" -s "$SERIAL" emu kill >/dev/null 2>&1 || true
      sleep 2
      kill -TERM "$EMU_PID" 2>/dev/null || true
    fi
  }
  trap cleanup_on_err ERR

  deadline=$((SECONDS + TIMEOUT))
  while true; do
    if ! kill -0 "$EMU_PID" 2>/dev/null; then
      echo "[bake:${AVD_NAME}] ERROR: emulator exited prematurely during first boot" >&2
      exit 1
    fi
    if (( SECONDS >= deadline )); then
      echo "[bake:${AVD_NAME}] ERROR: timed out after ${TIMEOUT}s waiting for boot" >&2
      exit 1
    fi
    state=$("$ADB_BIN" -s "$SERIAL" get-state 2>/dev/null || true)
    if [[ "$state" == "device" ]]; then
      boot=$("$ADB_BIN" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
      devboot=$("$ADB_BIN" -s "$SERIAL" shell getprop dev.bootcomplete 2>/dev/null | tr -d '\r')
      if [[ "$boot" == "1" && "$devboot" == "1" ]] && "$ADB_BIN" -s "$SERIAL" shell pm path android >/dev/null 2>&1; then
        break
      fi
    fi
    sleep 2
  done

  echo "[bake:${AVD_NAME}] First boot completed. Baking speed & test settings into userdata..."
  "$ADB_BIN" -s "$SERIAL" shell settings put global window_animation_scale 0 || true
  "$ADB_BIN" -s "$SERIAL" shell settings put global transition_animation_scale 0 || true
  "$ADB_BIN" -s "$SERIAL" shell settings put global animator_duration_scale 0 || true
  "$ADB_BIN" -s "$SERIAL" shell settings put global stay_on_while_plugged_in 3 || true
  "$ADB_BIN" -s "$SERIAL" shell settings put secure immersive_mode_confirmations confirmed || true
  "$ADB_BIN" -s "$SERIAL" shell svc power stayon true || true
  "$ADB_BIN" -s "$SERIAL" shell wm dismiss-keyguard >/dev/null 2>&1 || "$ADB_BIN" -s "$SERIAL" shell input keyevent 82 || true
  "$ADB_BIN" -s "$SERIAL" shell sync || true

  sleep 5

  if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
    echo "[bake:${AVD_NAME}] Saving Quick Boot snapshot '${EMU_SNAPSHOT_NAME}'..."
    save_out=$("$ADB_BIN" -s "$SERIAL" emu avd snapshot save "$EMU_SNAPSHOT_NAME" 2>&1 | tr -d '\r')
    echo "[bake:${AVD_NAME}] snapshot save output: ${save_out}"
    if grep -q 'KO:' <<<"$save_out" || [[ ! -f "$AVD_DIR/snapshots/${EMU_SNAPSHOT_NAME}/snapshot.pb" ]]; then
      echo "[bake:${AVD_NAME}] ERROR: snapshot '${EMU_SNAPSHOT_NAME}' failed to save cleanly" >&2
      exit 1
    fi
  fi

  echo "[bake:${AVD_NAME}] Shutting down cleanly..."
  "$ADB_BIN" -s "$SERIAL" emu kill >/dev/null 2>&1 || true

  kill_deadline=$((SECONDS + 60))
  while kill -0 "$EMU_PID" 2>/dev/null; do
    if (( SECONDS >= kill_deadline )); then
      echo "[bake:${AVD_NAME}] Sending SIGTERM to remaining emulator process..." >&2
      kill -TERM "$EMU_PID" 2>/dev/null || true
      sleep 2
      break
    fi
    sleep 1
  done
  wait "$EMU_PID" 2>/dev/null || true

  if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
    rm -rf "$AVD_DIR/snapshots/default_boot" "$AVD_DIR"/*.lock
  else
    rm -rf "$AVD_DIR/snapshots" "$AVD_DIR"/*.lock
  fi

  trap - ERR
  echo "[bake:${AVD_NAME}] Pre-warm complete (mode=${EMU_BOOT_MODE})."
  exit 0
fi

# Normal runtime mode (systemd)
if [[ "$EMU_BOOT_MODE" == "snapshot" ]]; then
  SNAPSHOT_PB="$AVD_DIR/snapshots/${EMU_SNAPSHOT_NAME}/snapshot.pb"
  if [[ -f "$SNAPSHOT_PB" ]]; then
    echo "[run:${AVD_NAME}] Booting from Quick Boot snapshot '${EMU_SNAPSHOT_NAME}' on port ${PORT}..."
    exec "$EMULATOR_BIN" "${COMMON_FLAGS[@]}" -snapshot "$EMU_SNAPSHOT_NAME" -no-snapshot-save
  fi
fi

if [[ "${EMU_SHARED_AVD:-1}" == "1" ]]; then
  echo "[run:${AVD_NAME}#${INSTANCE}] Booting from shared read-only pre-warmed AVD on port ${PORT}..."
  exec "$EMULATOR_BIN" "${COMMON_FLAGS[@]}" -read-only -no-snapshot
else
  echo "[run:${AVD_NAME}] Booting from pre-warmed userdata (-no-snapshot) on port ${PORT}..."
  exec "$EMULATOR_BIN" "${COMMON_FLAGS[@]}" -no-snapshot
fi
SCRIPT
sudo chmod 0755 /usr/local/bin/android-emu-run

sudo tee /usr/local/bin/wait-for-emulators >/dev/null <<'SCRIPT'
#!/usr/bin/env bash
# Wait until both Android emulators (emulator-5554 and emulator-5556) are booted and responsive.
# Usage: wait-for-emulators [--timeout SECONDS] [--quiet]
set -euo pipefail

# shellcheck source=/dev/null
source /etc/default/android-emulators

TIMEOUT=90
QUIET=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout|-t) TIMEOUT="$2"; shift 2 ;;
    --quiet|-q) QUIET=1; shift ;;
    *) echo "Usage: wait-for-emulators [--timeout SECONDS] [--quiet]" >&2; exit 2 ;;
  esac
done

ADB_BIN="$ANDROID_HOME/platform-tools/adb"
SERIALS=("emulator-${EMU_PORT_1}" "emulator-${EMU_PORT_2}")
START_TS=$SECONDS
DEADLINE=$((SECONDS + TIMEOUT))

is_ready() {
  local s="$1"
  [[ "$("$ADB_BIN" -s "$s" get-state 2>/dev/null || true)" == "device" ]] || return 1
  [[ "$("$ADB_BIN" -s "$s" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == "1" ]] || return 1
  "$ADB_BIN" -s "$s" shell pm path android >/dev/null 2>&1 || return 1
  return 0
}

ready_1=0
ready_2=0

while true; do
  if [[ "$ready_1" -eq 0 ]] && is_ready "${SERIALS[0]}"; then
    ready_1=1
    (( QUIET == 0 )) && echo "${SERIALS[0]} ready in $((SECONDS - START_TS))s"
  fi
  if [[ "$ready_2" -eq 0 ]] && is_ready "${SERIALS[1]}"; then
    ready_2=1
    (( QUIET == 0 )) && echo "${SERIALS[1]} ready in $((SECONDS - START_TS))s"
  fi
  if [[ "$ready_1" -eq 1 && "$ready_2" -eq 1 ]]; then
    (( QUIET == 0 )) && echo "All emulators ready in $((SECONDS - START_TS))s"
    exit 0
  fi
  if (( SECONDS >= DEADLINE )); then
    echo "Timed out after ${TIMEOUT}s (ready: ${SERIALS[0]}=${ready_1}, ${SERIALS[1]}=${ready_2})" >&2
    "$ADB_BIN" devices >&2 || true
    exit 1
  fi
  sleep 1
done
SCRIPT
sudo chmod 0755 /usr/local/bin/wait-for-emulators

# ---------------------------------------------------------------------------
# 7. Boat pre-stop hook: flush guest + host buffers WITHOUT killing emulators
#    - Warm resume (<10 min): emulators stay running in RAM (0s ready)
#    - Cold resume (>10 min): clean flushed disk + systemd auto-boots both emulators
# ---------------------------------------------------------------------------
mkdir -p "$HOME/.boat"
cat > "$HOME/.boat/pre-stop" <<'EOF'
#!/usr/bin/env bash
set -u
export HOME="/home/user"
if [[ -f /etc/default/android-emulators ]]; then
  # shellcheck source=/dev/null
  source /etc/default/android-emulators
fi
ADB_BIN="${ANDROID_HOME:-/opt/android-sdk}/platform-tools/adb"
if [[ -x "$ADB_BIN" ]]; then
  for port in "${EMU_PORT_1:-5554}" "${EMU_PORT_2:-5556}"; do
    timeout 5 "$ADB_BIN" -s "emulator-${port}" shell sync >/dev/null 2>&1 || true
  done
fi
sync || true
EOF
chmod 0755 "$HOME/.boat/pre-stop"

# ---------------------------------------------------------------------------
# 8. Install systemd services (persisted in /etc/systemd/system/ by Boat
#    snapshots -> auto-start in background on every cold-resume and --from deploy)
# ---------------------------------------------------------------------------
sudo tee /etc/systemd/system/enable-ksm.service >/dev/null <<'EOF'
[Unit]
Description=Enable Linux KSM for shared Android emulator RAM deduplication
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'if [ -w /sys/kernel/mm/ksm/run ]; then echo 1 > /sys/kernel/mm/ksm/run; echo 500 > /sys/kernel/mm/ksm/pages_to_scan; echo 50 > /sys/kernel/mm/ksm/sleep_millisecs; fi'

[Install]
WantedBy=multi-user.target
EOF

sudo tee /etc/systemd/system/adb-server.service >/dev/null <<EOF
[Unit]
Description=Android Debug Bridge (adb) server
After=local-fs.target

[Service]
Type=simple
User=user
Group=user
Environment=HOME=/home/user
EnvironmentFile=/etc/default/android-emulators
ExecStart=${ANDROID_HOME}/platform-tools/adb nodaemon server
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

sudo tee /etc/systemd/system/android-emulator@.service >/dev/null <<'EOF'
[Unit]
Description=Headless Android Emulator (instance %i)
After=local-fs.target adb-server.service enable-ksm.service
Wants=adb-server.service enable-ksm.service

[Service]
Type=simple
User=user
Group=user
SupplementaryGroups=kvm
Environment=HOME=/home/user
EnvironmentFile=/etc/default/android-emulators
ExecStart=/usr/local/bin/android-emu-run %i
TimeoutStopSec=30
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now enable-ksm.service adb-server.service

for _ in $(seq 1 20); do
  if systemctl is-active --quiet adb-server.service && (exec 3<>/dev/tcp/127.0.0.1/5037) 2>/dev/null; then
    break
  fi
  sleep 0.5
done

# ---------------------------------------------------------------------------
# 9. Pre-warm AVD(s)
# ---------------------------------------------------------------------------
sudo systemctl stop android-emulator@1.service android-emulator@2.service 2>/dev/null || true

if [[ "$EMU_SHARED_AVD" == "1" ]]; then
  log "Pre-warming single shared AVD (emu1)..."
  /usr/local/bin/android-emu-run --bake 1
else
  log "Pre-warming emu1 and emu2 in parallel (mode=${EMU_BOOT_MODE})..."
  /usr/local/bin/android-emu-run --bake 1 &
  PID_BAKE_1=$!
  /usr/local/bin/android-emu-run --bake 2 &
  PID_BAKE_2=$!
  BAKE_FAILED=0
  wait "$PID_BAKE_1" || BAKE_FAILED=1
  wait "$PID_BAKE_2" || BAKE_FAILED=1
  if [[ "$BAKE_FAILED" -ne 0 ]]; then
    log "ERROR: Failed to pre-warm one or more Android emulators."
    exit 1
  fi
fi

# ---------------------------------------------------------------------------
# 10. Enable & start both systemd emulator services
# ---------------------------------------------------------------------------
log "Enabling and starting android-emulator@1 and android-emulator@2..."
sudo systemctl enable --now android-emulator@1.service android-emulator@2.service

log "Verifying both emulators boot cleanly..."
/usr/local/bin/wait-for-emulators --timeout 90
adb devices

log "=== Dual Android Emulator setup complete ==="
