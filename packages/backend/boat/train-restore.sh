#!/usr/bin/env bash
set -euo pipefail

validate_training_image
root=/opt/disposabl-devices
avd=$root/android/avd/disposabl_android.avd
sdk=$root/android/sdk
restore_files=(
  "$avd/snapshots/default_boot/ram.bin"
  "$sdk/system-images/$android_runtime/default/x86_64/system.img"
  "$root/darling.sqsh"
)
if [[ -s "$root/seed.sqsh" ]]; then
  restore_files+=("$root/seed.sqsh")
else
  restore_files+=("$root"/x86sim-seed/jc-"$runtime_build"/*.aot)
fi
if [[ -s "$root/ios-device-seed.sqsh" ]]; then
  restore_files+=("$root/ios-device-seed.sqsh")
fi
if [[ -d "$root/runtime-parts" ]]; then
  parts=("$root"/runtime-parts/part-*)
  restore_files+=("${parts[0]}" "${parts[${#parts[@]} - 1]}")
else
  restore_files+=("$root/runtime.sqsh")
fi
for path in "${restore_files[@]}"; do test -s "$path"; done
printf '__system__%s\n' "${restore_files[@]}" > /tmp/disposabl-restore-training.paths

# Begin with the known boot files, then let Boat record the additional
# runtime parts the devices actually open while the snapshot hydrates.
restore_jobs=()
for path in "${restore_files[@]}"; do
  head -c 1 -- "$path" >/dev/null &
  restore_jobs+=("$!")
done
install_restore_launcher
for job in "${restore_jobs[@]}"; do wait "$job"; done
device="$HOME/.local/bin/disposabl-device"
deadline=$((SECONDS + 240))
until "$device" android status >/dev/null 2>&1 && timeout 4 "$device" iphone-duo ready; do
  if ((SECONDS >= deadline)); then
    tail -n 40 /var/tmp/disposabl-devices-"$(id -u)"/*-boot.log >&2 || true
    exit 1
  fi
  sleep 1
done
"$device" stop
