export const DEFAULT_DEVICE_SNAPSHOT = "disposabl-devices-v2";
export const deviceImageMissingExit = 42;

export function deviceImageCheck(fresh: boolean) {
  return `set -e
marker="$HOME/.local/share/disposabl-device-image-ephemeral-required"
v2_marker="$HOME/.local/share/disposabl-device-image-v2-required"
legacy_marker="$HOME/.local/share/disposabl-device-image-required"
${fresh ? 'mkdir -p "$HOME/.local/share"\ntouch "$marker"' : ''}
if [[ -e "$marker" || -e "$v2_marker" || -e "$legacy_marker" ]]; then
  root=/opt/disposabl-devices
  [[ -s "$root/versions.txt" && -x "$root/android/sdk/emulator/emulator" && -x "$root/agent-sim/bin/agent-sim" ]] || exit ${deviceImageMissingExit}
  if [[ -e "$marker" || -e "$v2_marker" ]]; then
    grep -Fqx 'ios-input=touch' "$root/versions.txt" &&
      grep -Fqx 'ios-runtime-layout=nbd-parts-32m' "$root/versions.txt" &&
      [[ -f "$root/android/quick-boot" ]] || exit ${deviceImageMissingExit}
  fi
  if [[ -e "$marker" ]]; then
    scratch="/var/tmp/disposabl-devices-$(id -u)"
    grep -Fqx 'device-state=ephemeral' "$root/versions.txt" &&
      [[ -f "$root/ephemeral-device-state" &&
        ( -s "$root/ios-device-seed.sqsh" || -d "$root/ios-device-seed" ) &&
        $(readlink "$root/ios/x86sim/var/device-a64-disposabl-duo") == "$scratch/iphone-duo/device" &&
        $(readlink "$root/agent-sim-home/installs") == "$scratch/iphone-duo/installs" ]] || exit ${deviceImageMissingExit}
  fi
  if grep -Fqx 'ios-runtime-layout=nbd-parts-32m' "$root/versions.txt"; then
    [[ -s "$root/runtime-parts/part-0000" && -s "$root/runtime-parts.py" &&
      -s "$root/runtime-parts.sha256" ]] || exit ${deviceImageMissingExit}
  fi
  if grep -Fqx 'ios-seed-layout=squashfs' "$root/versions.txt"; then
    [[ -s "$root/seed.sqsh" ]] || exit ${deviceImageMissingExit}
  fi
fi
`;
}

export const deviceLauncher = `#!/usr/bin/env bash
set -euo pipefail

DEVICES_ROOT=/opt/disposabl-devices
ANDROID_SDK="$DEVICES_ROOT/android/sdk"
ANDROID_AVD_BASE="$DEVICES_ROOT/android/avd"
ANDROID_USER_BASE="$DEVICES_ROOT/android/user"
AGENT_SIM_DIR="$DEVICES_ROOT/agent-sim"
AGENT_SIM_HOME_DIR="$DEVICES_ROOT/agent-sim-home"
# The guest adds /Volumes/SystemRoot to device paths. Keep the HID socket
# within Darwin's 103-byte limit, while still opening older snapshots.
X86SIM_XDG_DATA="$DEVICES_ROOT/ios"
[[ -d "$X86SIM_XDG_DATA/x86sim" ]] || X86SIM_XDG_DATA="$DEVICES_ROOT/x86sim-data"
X86SIM_SEED="$DEVICES_ROOT/x86sim-seed"
SHADER_SEED="$DEVICES_ROOT/shader-cache"

ANDROID_NAME=disposabl_android
ANDROID_PORT=5558
ANDROID_SERIAL="emulator-\${ANDROID_PORT}"
ANDROID_UNIT=disposabl-android-emulator
ANDROID_BOOT_UNIT=disposabl-android-boot
ANDROID_ADB_UNIT=disposabl-android-adb
IOS_DEVICE=disposabl-duo
IOS_BOOT_UNIT=disposabl-iphone-boot
IOS_RUNTIME_UNIT=disposabl-iphone-runtime
CACHE_ROOT="/var/tmp/disposabl-devices-$(id -u)"
LEAN_STARTUP=0
if [[ -f "$DEVICES_ROOT/ephemeral-device-state" && -f "$CACHE_ROOT/lean-startup" ]]; then
  LEAN_STARTUP=1
fi
if [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
  ANDROID_AVD_HOME="$CACHE_ROOT/android/avd"
else
  ANDROID_AVD_HOME="$ANDROID_AVD_BASE"
fi

export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="\${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
RAM_CACHE="$XDG_RUNTIME_DIR/disposabl-device-images"

android_env() {
  export ANDROID_HOME="$ANDROID_SDK"
  export ANDROID_SDK_ROOT="$ANDROID_SDK"
  export ANDROID_AVD_HOME
  export ANDROID_USER_HOME="$CACHE_ROOT/android/user"
  export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
  export PATH="$JAVA_HOME/bin:$ANDROID_SDK/platform-tools:$DEVICES_ROOT/bin:$PATH"
}

ios_env() {
  export AGENT_SIM_HOME="$AGENT_SIM_HOME_DIR"
  export AGENT_SIM_SCRIPTS="$AGENT_SIM_DIR/scripts"
  export XDG_DATA_HOME="$X86SIM_XDG_DATA"
  export X86SIM_DATA="$X86SIM_XDG_DATA/x86sim"
  export X86SIM_DH="$X86SIM_XDG_DATA/x86sim"
  export XDG_CACHE_HOME="$CACHE_ROOT/xdg-cache"
  export X86SIM_CACHE="$XDG_CACHE_HOME/x86sim"
  export X86SIM_SCRATCH="$XDG_CACHE_HOME/x86sim"
  export LP_NUM_THREADS="\${LP_NUM_THREADS:-4}"
  if ((LEAN_STARTUP)); then
    export X86SIM_A64_JITCACHE=0 X86SIM_A64_AOT=0
  fi
  if [[ -s "$DEVICES_ROOT/x86sim-version.txt" ]]; then
    export X86SIM_VERSION="$(<"$DEVICES_ROOT/x86sim-version.txt")"
  else
    # Existing user sandboxes may still contain the original image.
    export X86SIM_VERSION=0.5.2
    export A64_DPREFIX="/var/tmp/disposabl-ios-$(id -u)"
  fi
  export AGENT_SIM_SERVICES="\${AGENT_SIM_SERVICES:-apps}"
  # x86Sim 0.8.1 can use the AOT image for SpringBoard and apps with accessibility enabled.
  if [[ "$X86SIM_VERSION" == 0.8.1 ]]; then
    export AGENT_SIM_JIT_LIVE="\${AGENT_SIM_JIT_LIVE:-0}"
  fi
  if [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
    export AGENT_SIM_SKIP_COLD_STOP=1
    export A64_STATE="$CACHE_ROOT/iphone-duo/runtime-state"
    export X86SIM_STATE="$A64_STATE"
    # The runtime is read lazily after Boat releases the old VM. A blocked read can look idle.
    export A64_STALL_IDLE="\${A64_STALL_IDLE:-60}"
  fi
  if [[ -s "$X86SIM_SEED/live-room.txt" ]]; then
    export AGENT_SIM_LIVE_ROOM_SEED="$X86SIM_SEED/live-room.txt"
  fi
  if [[ -f "$DEVICES_ROOT/iphone-headless" ]]; then
    export X86SIM_HID=0 AGENT_SIM_WATCH=0
  else
    export AGENT_SIM_WATCH="\${AGENT_SIM_WATCH:-1}"
  fi
  if [[ "\${DISPOSABL_IOS_TRACE:-0}" == 1 ]]; then
    export AGENT_SIM_WATCH=0 A64_STALL_IDLE=480
  fi
}

mount_scratch_overlay() {
  local lower=$1 layers=$2 merged=$3 options
  mkdir -p "$layers/upper" "$layers/work" "$merged" || return
  if ! mountpoint -q "$merged"; then
    sudo -n mount -t overlay overlay -o "lowerdir=$lower,upperdir=$layers/upper,workdir=$layers/work" "$merged" || return
  fi
  options=$(findmnt -nr -o FS-OPTIONS -M "$merged") || return
  [[ ",$options," == *",lowerdir=$lower,"* && ",$options," == *",upperdir=$layers/upper,"* ]]
}

ios_stage_assets() {
  local stage="$CACHE_ROOT/ios-stage"
  if [[ ! -d "$stage" || -f "$stage/.pending" ]]; then
    (
      local work runtime_pid seed_pid darling_pid device_pid failed=0 bytes
      mkdir -p "$stage" || exit 1
      if [[ -d "$DEVICES_ROOT/runtime-parts" && -s "$DEVICES_ROOT/seed.sqsh" &&
        -s "$DEVICES_ROOT/ios-device-seed.sqsh" ]] && ! mountpoint -q "$stage"; then
        bytes=$(stat -c %s "$DEVICES_ROOT"/{seed,darling,ios-device-seed}.sqsh | awk '{sum += $1} END {printf "%.0f", sum}') || exit 1
        if ((bytes < 2 * 1024 * 1024 * 1024)); then
          sudo -n mount -t tmpfs -o "size=$((bytes + 1048576)),mode=0700,uid=$(id -u),gid=$(id -g)" tmpfs "$stage" || true
        fi
      fi
      touch "$stage/.pending" || exit 1
      work=$(mktemp -d "$stage/pending.XXXXXX") || exit 1
      trap 'rm -rf -- "$work"' EXIT
      if [[ -f "$DEVICES_ROOT/runtime.sqsh" ]]; then
        cp --reflink=auto -- "$DEVICES_ROOT/runtime.sqsh" "$work/runtime.sqsh" &
        runtime_pid=$!
      fi
      if [[ -s "$DEVICES_ROOT/seed.sqsh" ]]; then
        (
          if ((LEAN_STARTUP)); then
            mkdir -p "$stage/seed"
            if mountpoint -q "$stage/seed" ||
              sudo -n mount -t squashfs -o loop,ro,threads=4 "$DEVICES_ROOT/seed.sqsh" "$stage/seed"; then
              exit 0
            fi
          fi
          cp --reflink=auto -- "$DEVICES_ROOT/seed.sqsh" "$work/seed.sqsh"
        ) &
      else
        cp -a --reflink=auto -- "$X86SIM_SEED" "$work/seed" &
      fi
      seed_pid=$!
      cp --reflink=auto -- "$DEVICES_ROOT/darling.sqsh" "$work/darling.sqsh" &
      darling_pid=$!
      if [[ -s "$DEVICES_ROOT/ios-device-seed.sqsh" ]]; then
        cp --reflink=auto -- "$DEVICES_ROOT/ios-device-seed.sqsh" "$work/ios-device-seed.sqsh" &
        device_pid=$!
      fi
      if [[ -n "\${runtime_pid:-}" ]]; then wait "$runtime_pid" || failed=1; fi
      if [[ -n "\${device_pid:-}" ]]; then wait "$device_pid" || failed=1; fi
      wait "$seed_pid" || failed=1
      wait "$darling_pid" || failed=1
      ((failed == 0)) || { echo "Could not stage the iOS runtime and caches." >&2; exit 1; }
      mv -- "$work"/* "$stage/" || exit 1
      rm -f -- "$stage/.pending"
    ) || return
  fi
  X86SIM_SEED="$stage/seed"
  if [[ -s "$stage/seed.sqsh" ]] && ! mountpoint -q "$X86SIM_SEED"; then
    mkdir -p "$X86SIM_SEED" || return
    sudo -n mount -t squashfs -o loop,ro,threads=4 "$stage/seed.sqsh" "$X86SIM_SEED" || return
  fi
  ios_env
}

ios_mount_runtime_parts() {
  local layers=$1 socket="$1/parts.sock" block=/dev/nbd0
  local owner_file="$layers/nbd-client.pid" connected server_pid server_running=0 request_timeout=150
  if [[ "\${DISPOSABL_IOS_TRACE:-0}" == 1 ]]; then request_timeout=420; fi
  sudo -n modprobe nbd nbds_max=4 max_part=0 || return
  chmod 700 "$layers" || return
  if [[ -s "$layers/nbdkit.pid" ]]; then
    server_pid=$(<"$layers/nbdkit.pid")
    if [[ "$server_pid" =~ ^[0-9]+$ ]] && grep -zFqx -- "$socket" "/proc/$server_pid/cmdline" 2>/dev/null; then
      server_running=1
    fi
  fi
  connected=$(cat /sys/block/nbd0/pid 2>/dev/null || true)
  if [[ -n "$connected" ]]; then
    if [[ ! -r "$owner_file" || $(<"$owner_file") != "$connected" ]]; then
      echo "The iPhone runtime block device is already in use." >&2
      return 1
    fi
    if ((server_running)); then
      sudo -n mount -t squashfs -o ro,threads=4 "$block" "$layers/lower"
      return
    fi
    sudo -n nbd-client -d "$block" || return
    rm -f "$owner_file"
  fi
  if ((!server_running)); then
    systemctl --user stop "$IOS_RUNTIME_UNIT" >/dev/null 2>&1 || true
    rm -f "$socket"
    local -a nbd_filters=() nbd_options=()
    if [[ -s "$DEVICES_ROOT/runtime-parts.bytes" ]]; then
      nbd_options+=("image-size=$(<"$DEVICES_ROOT/runtime-parts.bytes")")
    fi
    if [[ "\${DISPOSABL_IOS_TRACE:-0}" == 1 ]]; then
      nbd_filters+=(--filter=log)
      nbd_options+=("logfile=$layers/boot-reads.log")
    fi
    local boot_source="$DEVICES_ROOT/ios-runtime-boot.bin" boot_cache="$layers/boot-cache.bin"
    local boot_hash="$DEVICES_ROOT/ios-runtime-boot.sha256" digest
    if ((!LEAN_STARTUP)) && [[ -s "$boot_source" && -s "$boot_hash" ]]; then
      # Keep boot pages off the disk Boat is busy restoring. A failed copy is
      # harmless because the reader can always use the canonical runtime parts.
      if [[ $(findmnt -nr -o FSTYPE -T "$XDG_RUNTIME_DIR") == tmpfs ]] && mkdir -p "$RAM_CACHE"; then
        boot_cache="$RAM_CACHE/iphone-boot.bin"
      fi
      digest=$(<"$boot_hash")
      nbd_options+=("boot-cache=$boot_cache" "runtime-sha=$(<"$DEVICES_ROOT/runtime-parts.sha256")")
      if [[ ! -s "$boot_cache" ]]; then
        systemd-run --user --quiet --collect --unit disposabl-iphone-boot-pages --service-type exec -- \\
          bash -c 'cp --reflink=auto -- "$1" "$2.part" &&
            printf "%s  %s\\n" "$3" "$2.part" | sha256sum -c --quiet &&
            mv -f -- "$2.part" "$2" || { rm -f -- "$2.part"; exit 1; }' \\
          ios-boot-pages "$boot_source" "$boot_cache" "$digest" 9>&- || true
      fi
    fi
    systemd-run --user --quiet --collect --unit "$IOS_RUNTIME_UNIT" --service-type exec \\
      --property "StandardOutput=append:$layers/nbdkit.log" --property StandardError=inherit -- \\
      /usr/bin/nbdkit -f -r -U "$socket" "\${nbd_filters[@]}" python "$DEVICES_ROOT/runtime-parts.py" \\
      dir="$DEVICES_ROOT/runtime-parts" "\${nbd_options[@]}" 9>&- || return
    server_pid=$(systemctl --user show "$IOS_RUNTIME_UNIT" -p MainPID --value)
    [[ "$server_pid" =~ ^[1-9][0-9]*$ ]] || return 1
    printf '%s\\n' "$server_pid" > "$layers/nbdkit.pid" || return
  fi
  # Older templates enumerate the lazy parts before nbdkit binds its socket.
  local deadline=$((SECONDS + 90))
  while [[ ! -S "$socket" ]]; do
    if ((SECONDS >= deadline)) || ! kill -0 "$server_pid" 2>/dev/null; then
      echo "The iPhone runtime block server did not open its socket." >&2
      return 1
    fi
    sleep 0.1
  done
  sudo -n nbd-client -unix "$socket" "$block" -timeout "$request_timeout" || return
  cat /sys/block/nbd0/pid > "$owner_file" || return
  sudo -n mount -t squashfs -o ro,threads=4 "$block" "$layers/lower"
}

ios_mount_darling() {
  local stage="$CACHE_ROOT/ios-stage" target=/opt/x86sim/darling
  if [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
    target="$CACHE_ROOT/ios-runtime/darling"
  fi
  if ! mountpoint -q "$target" 2>/dev/null; then
    sudo -n mkdir -p "$target" || return
    sudo -n mount -t squashfs -o loop,ro "$stage/darling.sqsh" "$target" || return
  fi
}

ios_mount_device() {
  local state=$1 lower="$DEVICES_ROOT/ios-device-seed"
  local archive="$CACHE_ROOT/ios-stage/ios-device-seed.sqsh"
  mkdir -p "$state/installs" || return
  if [[ -s "$archive" ]]; then
    lower="$state/device-layer/lower"
    mkdir -p "$lower" || return
    if ! mountpoint -q "$lower"; then
      sudo -n mount -t squashfs -o loop,ro,threads=4 "$archive" "$lower" || return
    fi
  fi
  mount_scratch_overlay "$lower" "$state/device-layer" "$state/device"
}

ios_mount_runtime() {
  local rt_name
  rt_name=$(cat "$DEVICES_ROOT/runtime-name.txt" 2>/dev/null || true)
  if [[ -n "$rt_name" && ( -f "$DEVICES_ROOT/runtime.sqsh" || -d "$DEVICES_ROOT/runtime-parts" ) ]]; then
    local rr layers="$CACHE_ROOT/ios-runtime"
    if [[ -s "$DEVICES_ROOT/ios-runtime-info.plist" ]]; then
      # dyld_sim expects the resolved RuntimeRoot to sit inside a .simruntime bundle.
      local contents="$layers/iOS.simruntime/Contents"
      mkdir -p "$contents/Resources" || return
      if [[ ! -f "$contents/Info.plist" ]]; then
        install -m 0644 "$DEVICES_ROOT/ios-runtime-info.plist" "$contents/Info.plist" || return
      fi
      rr="$contents/Resources/RuntimeRoot"
    elif [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
      rr="$layers/root"
    else
      rr=$(readlink -f "$X86SIM_XDG_DATA/x86sim/runtimes/$rt_name/RuntimeRoot") || return
    fi
    mkdir -p "$layers/lower" || return
    if ! mountpoint -q "$layers/lower"; then
      if [[ -d "$DEVICES_ROOT/runtime-parts" ]]; then
        ios_mount_runtime_parts "$layers" || return
      else
        sudo -n mount -t squashfs -o loop,ro "$CACHE_ROOT/ios-stage/runtime.sqsh" "$layers/lower" || return
      fi
    fi
    # x86Sim rebuilds LaunchAngels in RuntimeRoot on each boot.
    mount_scratch_overlay "$layers/lower" "$layers" "$rr"
  fi
}

android_adb_listening() {
  timeout 1 bash -c ': </dev/tcp/127.0.0.1/5037' 2>/dev/null
}

android_ready() {
  android_env
  local adb="$ANDROID_SDK/platform-tools/adb"
  [[ -x "$adb" ]] && systemctl --user is-active --quiet "$ANDROID_ADB_UNIT" && android_adb_listening 9>&- &&
    [[ $(timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d "\\r") == 1 ]] &&
    timeout 5 "$adb" 9>&- -s "$ANDROID_SERIAL" shell cmd package path android 2>/dev/null | grep -q "^package:"
}

android_restore_quick_boot_memory() {
  local state=$1 snapshot="$ANDROID_AVD_HOME/$ANDROID_NAME.avd/snapshots/default_boot"
  local memory="$snapshot/ram.bin" store="$state/quick-boot-memory" bytes started=$SECONDS
  local archive="$snapshot/ram.bin.zst" parts="$snapshot/ram-parts" stage
  [[ -s "$archive" || -s "$parts/part-0000" ]] || return 0
  if mountpoint -q "$memory"; then return 0; fi
  bytes=$(<"$snapshot/ram-size.txt")
  [[ "$bytes" =~ ^[1-9][0-9]{0,9}$ ]] || return 1
  mkdir -p "$store"
  if ! mountpoint -q "$store"; then
    sudo -n mount -t tmpfs -o "size=$((bytes + 1048576)),mode=0700,uid=$(id -u),gid=$(id -g)" tmpfs "$store" || return
  fi
  if [[ ! -s "$store/ram.bin" ]]; then
    if [[ -s "$parts/part-0000" ]]; then
      stage=$(mktemp -d "$state/ram-parts.XXXXXX") || return 1
      # Retrieve distinct snapshot files concurrently. A single lazy file
      # deferred Android startup until all of its compressed data arrived.
      if ! printf '%s\\0' "$parts"/part-* | xargs -0 -P 6 -n 1 -- cp -t "$stage" -- ||
        ! (set -o pipefail; cat -- "$stage"/part-* | zstd -dq -c > "$store/ram.bin.part"); then
        rm -rf -- "$stage"
        rm -f -- "$store/ram.bin.part"
        return 1
      fi
      rm -rf -- "$stage"
    elif ! zstd -dq -c -- "$archive" > "$store/ram.bin.part"; then
      rm -f -- "$store/ram.bin.part"
      return 1
    fi
    if [[ $(stat -c %s "$store/ram.bin.part") != "$bytes" ]]; then
      rm -f -- "$store/ram.bin.part"
      return 1
    fi
    mv -f -- "$store/ram.bin.part" "$store/ram.bin" || return
  fi
  touch "$memory" || return
  sudo -n mount --bind "$store/ram.bin" "$memory" || return
  printf 'Android Quick Boot RAM staged in %ss\\n' "$((SECONDS - started))"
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
    if [[ ! -f "$ANDROID_USER_HOME/adbkey" && -f "$ANDROID_USER_BASE/adbkey" ]]; then
      cp -a "$ANDROID_USER_BASE/." "$ANDROID_USER_HOME/"
    fi
    local adb="$ANDROID_SDK/platform-tools/adb"
    if ! systemctl --user is-active --quiet "$ANDROID_ADB_UNIT"; then
      # The boot unit exits after readiness, so keep its ADB server in a
      # separate service. Replace a server started by an older launcher.
      if android_adb_listening 9>&-; then "$adb" kill-server 9>&-; fi
      systemd-run --user --quiet --collect --unit "$ANDROID_ADB_UNIT" --service-type exec \\
        --property Restart=always --property RestartSec=1s \\
        --setenv "ANDROID_USER_HOME=$ANDROID_USER_HOME" -- "$adb" nodaemon server 9>&-
    fi
    if android_ready; then
      echo "$ANDROID_SERIAL ready"
      exit 0
    fi
    if [[ "$ANDROID_AVD_HOME" != "$ANDROID_AVD_BASE" ]]; then
      mount_scratch_overlay "$ANDROID_AVD_BASE" "$state/avd-layer" "$ANDROID_AVD_HOME" || exit 1
      local ini="$ANDROID_AVD_HOME/$ANDROID_NAME.ini" path="path=$ANDROID_AVD_HOME/$ANDROID_NAME.avd"
      if ! grep -Fxq "$path" "$ini"; then
        sed -i "s#^path=.*#$path#" "$ini" || exit 1
        grep -Fxq "$path" "$ini" || exit 1
      fi
      if ((!LEAN_STARTUP)); then android_restore_quick_boot_memory "$state" || exit 1; fi
    fi
    local -a snapshot=(-no-snapshot-save)
    # The Android 17 snapshot restores on the writable, sandbox-local AVD.
    # Keep the original flags for sandboxes provisioned from older images.
    if ((LEAN_STARTUP)) || [[ -f "$DEVICES_ROOT/android/always-cold" ]]; then
      snapshot=(-no-snapshot)
    elif [[ ! -f "$DEVICES_ROOT/android/quick-boot" ]]; then
      snapshot+=(-read-only)
    fi
    local pid boot_id current_boot
    if [[ -r "$state/emulator.pid" ]]; then
      read -r pid boot_id < "$state/emulator.pid" || true
    fi
    current_boot=$(</proc/sys/kernel/random/boot_id)
    if [[ -z "\${pid:-}" || "\${boot_id:-}" != "$current_boot" ]] ||
      ! grep -aq 'qemu-system' "/proc/$pid/cmdline" 2>/dev/null; then
      if ! systemctl --user is-active --quiet "$ANDROID_UNIT"; then
        : > "$state/emulator.log"
        systemd-run --user --quiet --collect --unit "$ANDROID_UNIT" --service-type exec \\
          --property "StandardOutput=append:$state/emulator.log" --property StandardError=inherit \\
          --setenv "ANDROID_HOME=$ANDROID_HOME" --setenv "ANDROID_SDK_ROOT=$ANDROID_SDK_ROOT" \\
          --setenv "ANDROID_AVD_HOME=$ANDROID_AVD_HOME" --setenv "ANDROID_USER_HOME=$ANDROID_USER_HOME" \\
          --setenv "JAVA_HOME=$JAVA_HOME" --setenv "PATH=$PATH" -- \\
          "$ANDROID_SDK/emulator/emulator" "@$ANDROID_NAME" -port "$ANDROID_PORT" \\
          -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect "\${snapshot[@]}" 9>&-
      fi
      pid=$(systemctl --user show "$ANDROID_UNIT" -p MainPID --value)
      [[ "$pid" =~ ^[1-9][0-9]*$ ]] || exit 1
      printf '%s %s\\n' "$pid" "$current_boot" > "$state/emulator.pid"
    fi
    for ((i = 0; i < 90; i++)); do
      if android_ready; then
        echo "$ANDROID_SERIAL ready"
        exit 0
      fi
      if ! kill -0 "$pid" 2>/dev/null; then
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
  systemctl --user stop "$ANDROID_BOOT_UNIT" >/dev/null 2>&1 || true
  if android_adb_listening; then
    "$ANDROID_SDK/platform-tools/adb" -s "$ANDROID_SERIAL" emu kill >/dev/null 2>&1 || true
  fi
  systemctl --user stop "$ANDROID_UNIT" >/dev/null 2>&1 || true
  systemctl --user stop "$ANDROID_ADB_UNIT" >/dev/null 2>&1 || true
  rm -f "$CACHE_ROOT/android/emulator.pid"
}

ios_stage_shaders() (
  ios_env
  mkdir -p "$XDG_CACHE_HOME"
  exec 7>"$CACHE_ROOT/shaders.lock"
  flock 7
  [[ ! -e "$XDG_CACHE_HOME/.disposabl-shaders-ready" ]] || return 0
  local d stage
  local archive="$DEVICES_ROOT/ios-shaders.tar.zst"
  stage=$(mktemp -d "$CACHE_ROOT/shaders.XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  if [[ -s "$archive" ]]; then
    tar --zstd -xf "$archive" -C "$stage"
  else
    for d in mesa_shader_cache metal2vulkan; do
      if [[ -d "$SHADER_SEED/$d" && ! -d "$XDG_CACHE_HOME/$d" ]]; then
        cp -a -- "$SHADER_SEED/$d" "$stage/"
      fi
    done
  fi
  for d in mesa_shader_cache metal2vulkan; do
    if [[ -d "$stage/$d" && ! -d "$XDG_CACHE_HOME/$d" ]]; then
      mv -- "$stage/$d" "$XDG_CACHE_HOME/"
    fi
  done
  touch "$XDG_CACHE_HOME/.disposabl-shaders-ready"
)

ios_seed_caches() {
  ios_env
  mkdir -p "$X86SIM_CACHE/metal-framework-extract"
  local d f base
  for d in "$X86SIM_SEED"/jc-*; do
    [[ -d "$d" ]] || continue
    base=$(basename "$d")
    mkdir -p "$X86SIM_CACHE/$base"
    for f in "$d"/*; do
      [[ -e "$f" ]] || continue
      ln -sfn "$f" "$X86SIM_CACHE/$base/$(basename "$f")"
    done
  done
  if [[ -d "$X86SIM_SEED/metal-framework-extract" && -z "$(ls -A "$X86SIM_CACHE/metal-framework-extract" 2>/dev/null || true)" ]]; then
    cp -a "$X86SIM_SEED/metal-framework-extract/." "$X86SIM_CACHE/metal-framework-extract/"
  fi
}

ios_touch_ready() {
  local device="$X86SIM_DATA/var/device-a64-$IOS_DEVICE"
  if [[ ! -f "$DEVICES_ROOT/iphone-headless" ]]; then
    python3 -I -c 'import socket, sys; s = socket.socket(socket.AF_UNIX); s.settimeout(0.4); s.connect(sys.argv[1])' \\
      "$device/data/simhid.sock" 2>/dev/null || return 1
  fi
}

ios_ready() {
  ios_env
  local ring="$X86SIM_CACHE/rings/x86sim-a64-$IOS_DEVICE-simfb.ring"
  local app="$AGENT_SIM_HOME/x86sim-$X86SIM_VERSION/AppRun"
  local device="$X86SIM_DATA/var/device-a64-$IOS_DEVICE"
  local unit="agent-sim-phone-$IOS_DEVICE" invocation
  [[ -f "$ring" && -x "$app" ]] && systemctl --user is-active --quiet "$unit" || return 1
  if grep -Fqx 'ios-input=touch' "$DEVICES_ROOT/versions.txt" 2>/dev/null; then
    invocation=$(systemctl --user show "$unit" -p InvocationID --value)
    local stamp="$CACHE_ROOT/iphone-duo/app-service.ready"
    [[ -n "$invocation" && -r "$stamp" ]] || return 1
    if [[ $(<"$stamp") != "$invocation" ]]; then
      # The phone watchdog can restart the unit outside our launcher.
      ios_start_background || true
      return 1
    fi
  fi
  ios_touch_ready || return 1
  [[ -n "\${invocation:-}" ]] ||
    X86SIM_DEVICE="$device" SIMFB_RING_LINUX="$ring" timeout 3 "$app" x86sim wait home 1 >/dev/null 2>&1
}

ios_wait_app_service() {
  local state=$1 unit="agent-sim-phone-$IOS_DEVICE" invocation deadline=$((SECONDS + 30))
  local device="$X86SIM_DATA/var/device-a64-$IOS_DEVICE"
  local app="$AGENT_SIM_HOME/x86sim-$X86SIM_VERSION/AppRun"
  grep -Fqx 'ios-input=touch' "$DEVICES_ROOT/versions.txt" 2>/dev/null || return 0
  while ((SECONDS < deadline)); do
    invocation=$(systemctl --user show "$unit" -p InvocationID --value)
    if [[ -n "$invocation" && -r "$state/app-service.ready" ]] &&
      [[ $(<"$state/app-service.ready") == "$invocation" ]]; then
      return 0
    fi
    # Ask Launch Services through the same guest bridge used to install and launch apps.
    if [[ -n "$invocation" && ! -e "$device/data/tmp/x86sim-openurl" ]] &&
      X86SIM_DEVICE="$device" timeout 10 "$app" x86sim listapps --json |
        jq -e 'has("com.apple.Preferences")' >/dev/null &&
      [[ $(systemctl --user show "$unit" -p InvocationID --value) == "$invocation" ]]; then
      printf '%s\\n' "$invocation" > "$state/app-service.ready"
      return
    fi
    sleep 1
  done
  echo "The iPhone home screen loaded, but the app service did not respond." >&2
  return 1
}

ios_wait_for_home() {
  local default_wait=150 wait_seconds
  if [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then default_wait=420; fi
  wait_seconds="\${DISPOSABL_IOS_WAIT_TIMEOUT:-$default_wait}"
  local phone="$AGENT_SIM_DIR/scripts/phone.sh"
  if [[ "\${DISPOSABL_IOS_TRACE:-0}" != 1 && ! -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
    TIMEOUT="$wait_seconds" bash "$phone" wait "$IOS_DEVICE"
    return
  fi
  # During restore, idle CPU can mean the phone is waiting for runtime files.
  # Let that boot finish before invoking agent-sim's stall-detecting waiter.
  local ring="$X86SIM_CACHE/rings/x86sim-a64-$IOS_DEVICE-simfb.ring"
  local app="$AGENT_SIM_HOME/x86sim-$X86SIM_VERSION/AppRun"
  local device="$X86SIM_DATA/var/device-a64-$IOS_DEVICE"
  local deadline=$((SECONDS + wait_seconds))
  while ((SECONDS < deadline)) && systemctl --user is-active --quiet "agent-sim-phone-$IOS_DEVICE"; do
    if [[ -f "$ring" ]] && ios_touch_ready &&
      X86SIM_DEVICE="$device" SIMFB_RING_LINUX="$ring" timeout 3 "$app" x86sim wait home 1 >/dev/null 2>&1; then
      # The upstream waiter also applies the app accessibility preferences.
      TIMEOUT=45 timeout 55 bash "$phone" wait "$IOS_DEVICE"
      return
    fi
    sleep 1
  done
  echo "The iPhone did not reach home with touch within \${wait_seconds}s." >&2
  return 1
}

ios_start() {
  ios_env
  [[ -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || { echo "An iPhone simulator is not preinstalled in this sandbox." >&2; return 1; }
  local state="$CACHE_ROOT/iphone-duo"
  mkdir -p "$state"
  (
    exec 9>"$state/start.lock"
    flock 9
    ios_ready && exit 0
    local started=$SECONDS shader_pid
    ios_stage_shaders 9>&- &
    shader_pid=$!
    if [[ -d "$DEVICES_ROOT/runtime-parts" ]]; then
      local runtime_pid failed=0
      ios_mount_runtime &
      runtime_pid=$!
      ios_stage_assets || failed=1
      wait "$runtime_pid" || { echo "Could not mount the iPhone runtime." >&2; failed=1; }
      ((failed == 0)) && ios_mount_darling || exit 1
    elif [[ -f "$DEVICES_ROOT/runtime.sqsh" ]]; then
      ios_stage_assets && ios_mount_runtime && ios_mount_darling || exit 1
    else
      # Darling on the original image needs the real filesystem.
      local waited=0
      while [[ $(findmnt -n -o SOURCE -T /opt/disposabl-devices 2>/dev/null) == *lazyfs* ]]; do
        (( waited < 300 )) || { echo "Timed out waiting for device files to restore." >&2; exit 1; }
        sleep 2
        waited=$((waited + 2))
      done
    fi
    if [[ -f "$DEVICES_ROOT/ephemeral-device-state" ]]; then
      ios_mount_device "$state" || exit 1
      local registry_seed="$DEVICES_ROOT/ios-launch-services-seed.tar.zst"
      if [[ -s "$registry_seed" && ! -f "$state/launch-services-seeded" ]]; then
        tar --zstd -xf "$registry_seed" -C "$state/device/data/var/db/lsd" || exit 1
        touch "$state/launch-services-seeded"
      fi
    fi
    printf 'iPhone runtime and device storage mounted in %ss\\n' "$((SECONDS - started))"
    ios_seed_caches
    wait "$shader_pid" || exit 1
    printf 'iPhone caches prepared in %ss from launcher start\\n' "$((SECONDS - started))"
    if ! systemctl --user is-active --quiet "agent-sim-phone-$IOS_DEVICE"; then
      bash "$AGENT_SIM_DIR/scripts/phone.sh" start "$IOS_DEVICE" 9>&-
    fi
    printf 'iPhone service started in %ss from launcher start\\n' "$((SECONDS - started))"
    ios_wait_for_home 9>&- || exit 1
    printf 'iPhone home and input ready in %ss\\n' "$((SECONDS - started))"
    ios_wait_app_service "$state"
  )
}

ios_stop() {
  ios_env
  systemctl --user stop "$IOS_BOOT_UNIT" >/dev/null 2>&1 || true
  bash "$AGENT_SIM_DIR/scripts/phone.sh" stop "$IOS_DEVICE" >/dev/null 2>&1 || true
}

submit_device_boot() (
  local unit=$1 log=$2
  shift 2
  exec 8>"$CACHE_ROOT/$unit.submit.lock"
  flock 8
  # The launch request can exit while snapshot files are still staging.
  case "$(systemctl --user show "$unit" -p ActiveState --value)" in
    active|activating) return 0 ;;
  esac
  systemd-run --user --quiet --collect --unit "$unit" --service-type exec \\
    --property "StandardOutput=append:$log" --property StandardError=inherit "$@" 8>&-
)

ios_start_background() {
  submit_device_boot "$IOS_BOOT_UNIT" "$CACHE_ROOT/ios-boot.log" \\
    --property Restart=on-failure --property RestartSec=1s \\
    --property StartLimitIntervalSec=5min --property StartLimitBurst=2 \\
    --setenv "AGENT_SIM_SERVICES=\${AGENT_SIM_SERVICES:-apps}" \\
    --setenv "AGENT_SIM_WATCH=\${AGENT_SIM_WATCH:-1}" \\
    --setenv "DISPOSABL_IOS_WAIT_TIMEOUT=\${DISPOSABL_IOS_WAIT_TIMEOUT:-}" \\
    --setenv "DISPOSABL_IOS_TRACE=\${DISPOSABL_IOS_TRACE:-0}" \\
    --setenv "LP_NUM_THREADS=\${LP_NUM_THREADS:-4}" -- "$0" iphone-duo start
}

toolchain_start() {
  local component=$1 archive target version layers="$CACHE_ROOT/toolchain-$1"
  case "$component" in
    exact)
      archive="$DEVICES_ROOT/exact-kit.sqsh"
      target="$HOME/.local/share/disposabl-exact-kit"
      ;;
    ndk)
      archive="$DEVICES_ROOT/android-ndk.sqsh"
      [[ -s "$archive" ]] || return 0
      version=$(<"$DEVICES_ROOT/android-ndk-version.txt")
      [[ "$version" =~ ^[0-9]+[.][0-9]+[.][0-9]+$ ]] || return 1
      target="$ANDROID_SDK/ndk/$version"
      ;;
    *) return 2 ;;
  esac
  [[ -s "$archive" ]] || return 0
  mkdir -p "$layers/lower" "$target"
  (
    exec 9>"$layers/start.lock"
    flock 9
    if mountpoint -q "$target"; then return 0; fi
    if ! mountpoint -q "$layers/lower"; then
      # A packed toolchain can be mounted directly after Boat restores it.
      # Avoid a second copy on the same disk that is serving the simulators.
      if ! sudo -n mount -t squashfs -o loop,ro,threads=4 "$archive" "$layers/lower"; then
        if [[ ! -s "$layers/source.sqsh" ]]; then
          cp --reflink=auto -- "$archive" "$layers/source.sqsh.part"
          mv -f -- "$layers/source.sqsh.part" "$layers/source.sqsh"
        fi
        sudo -n mount -t squashfs -o loop,ro,threads=4 "$layers/source.sqsh" "$layers/lower"
      fi
    fi
    if [[ "$component" == exact ]]; then
      mount_scratch_overlay "$layers/lower" "$layers" "$target"
    else
      sudo -n mount --bind "$layers/lower" "$target"
    fi
  )
}

cmd=\${1:-}
case "$cmd" in
  start)
    android_start
    ios_start
    ;;
  start-bg)
    mkdir -p "$CACHE_ROOT"
    [[ ! -x "$ANDROID_SDK/emulator/emulator" ]] ||
      submit_device_boot "$ANDROID_BOOT_UNIT" "$CACHE_ROOT/android-boot.log" \\
        --property Restart=on-failure --property RestartSec=1s \\
        --property StartLimitIntervalSec=5min --property StartLimitBurst=2 -- "$0" android start
    [[ ! -x "$AGENT_SIM_DIR/bin/agent-sim" ]] || ios_start_background
    [[ ! -s "$DEVICES_ROOT/exact-kit.sqsh" ]] ||
      submit_device_boot disposabl-exact-kit "$CACHE_ROOT/exact-kit-boot.log" -- "$0" toolchain exact
    [[ ! -s "$DEVICES_ROOT/android-ndk.sqsh" ]] ||
      submit_device_boot disposabl-android-ndk "$CACHE_ROOT/android-ndk-boot.log" -- "$0" toolchain ndk
    ;;
  toolchain) toolchain_start "\${2:?Specify exact or ndk}" ;;
  stop)
    android_stop
    ios_stop
    ;;
  status)
    if [[ ! -x "$ANDROID_SDK/emulator/emulator" ]]; then
      echo "android: unavailable (emulator files missing)"
    elif android_ready; then
      echo "android: $ANDROID_SERIAL ready"
    else
      echo "android: not ready (run disposabl-device android start to wait)"
    fi
    ios_env
    if [[ ! -x "$AGENT_SIM_DIR/bin/agent-sim" ]]; then
      echo "iphone-duo: unavailable (simulator files missing)"
    elif ios_ready; then
      echo "iphone-duo: $IOS_DEVICE ready"
    else
      echo "iphone-duo: not ready (run disposabl-device iphone-duo start to wait)"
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
      ready) ios_ready ;;
      aot-status)
        ios_env
        exec "$AGENT_SIM_HOME/x86sim-$X86SIM_VERSION/AppRun" aot --device \\
          "$X86SIM_DATA/var/device-a64-$IOS_DEVICE" status --json
        ;;
      sim)
        ios_env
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

export const deviceInstallScript = `#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$HOME/.local/bin"
launcher=$(mktemp "$HOME/.local/bin/disposabl-device.XXXXXX")
trap 'rm -f -- "$launcher"' EXIT
cat > "$launcher" <<'DISPOSABL_DEVICE_LAUNCHER_EOF'
${deviceLauncher}DISPOSABL_DEVICE_LAUNCHER_EOF
chmod 755 "$launcher"
mv -f -- "$launcher" "$HOME/.local/bin/disposabl-device"
`;

export const leanDeviceSetupScript = deviceInstallScript + `
cache="/var/tmp/disposabl-devices-$(id -u)"
mkdir -p "$cache"
touch "$cache/lean-startup"
exec "$HOME/.local/bin/disposabl-device" start-bg
`;
