#!/usr/bin/env bash
set -euo pipefail

validate_training_image
root=/opt/disposabl-devices
avd=$root/android/avd/disposabl_android.avd
sdk=$root/android/sdk
android_boot="$avd/snapshots/default_boot"
restore_files=(
  "$sdk/system-images/$android_runtime/default/x86_64/system.img"
  "$root/darling.sqsh"
)
if [[ -s "$android_boot/ram-parts/part-0000" ]]; then
  restore_files+=("$android_boot"/ram-parts/part-*)
elif [[ -s "$android_boot/ram.bin.zst" ]]; then
  restore_files+=("$android_boot/ram.bin.zst")
else
  restore_files+=("$android_boot/ram.bin")
fi
if [[ -s "$root/seed.sqsh" ]]; then
  restore_files+=("$root/seed.sqsh")
else
  restore_files+=("$root"/x86sim-seed/jc-"$runtime_build"/*.aot)
fi
if [[ -s "$root/ios-device-seed.sqsh" ]]; then
  restore_files+=("$root/ios-device-seed.sqsh")
fi
if [[ -s "$root/ios-shaders.tar.zst" ]]; then
  restore_files+=("$root/ios-shaders.tar.zst")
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
  if [[ "$path" == "$root"/runtime-parts/part-* ]]; then
    # SquashFS mounts read the first and last parts, including its metadata.
    cat -- "$path" >/dev/null &
  else
    head -c 1 -- "$path" >/dev/null &
  fi
  restore_jobs+=("$!")
done
# Training can wait for the whole snapshot to download. Restarting a phone
# blocked on restore I/O loses its boot trace and can race the next session.
export AGENT_SIM_WATCH=0 DISPOSABL_IOS_WAIT_TIMEOUT=540 DISPOSABL_IOS_TRACE=1
install_restore_launcher
for job in "${restore_jobs[@]}"; do wait "$job"; done
device="$HOME/.local/bin/disposabl-device"
deadline=$((SECONDS + 600))
until "$device" android status >/dev/null 2>&1 && timeout 4 "$device" iphone-duo ready; do
  if ((SECONDS >= deadline)); then
    tail -n 40 /var/tmp/disposabl-devices-"$(id -u)"/*-boot.log >&2 || true
    exit 1
  fi
  sleep 1
done
"$device" stop
bake_ios_boot_cache "/var/tmp/disposabl-devices-$(id -u)/ios-runtime/boot-reads.log" "$root"
sha256sum "$root/ios-runtime-boot.bin" | cut -d " " -f1 > "$root/ios-runtime-boot.sha256"
install_trained_runtime_reader "$root/runtime-parts.py"

# Launch Services stores absolute paths. The seed installed by the original
# builder predates the scratch mount, so it makes lsd index the runtime again.
scratch="/var/tmp/disposabl-devices-$(id -u)"
registry="$scratch/iphone-duo/device/data/var/db/lsd"
runtime="/Volumes/SystemRoot$scratch/ios-runtime/iOS.simruntime/Contents/Resources/RuntimeRoot"
shopt -s nullglob
stores=("$registry"/{,SystemDataOnly-}com.apple.LaunchServices-*-v2.csstore)
if (( ${#stores[@]} != 2 )); then
  echo "Launch Services did not initialize both simulator stores." >&2
  exit 1
fi
stage=$(mktemp -d "$scratch/launch-services-seed.XXXXXX")
seed=$(mktemp "$root/ios-launch-services-seed.XXXXXX")
trap 'rm -rf -- "$stage"; rm -f -- "$seed"' EXIT
for store in "${stores[@]}"; do
  source=$store
  if ! grep -aFq -- "$runtime" "$store"; then
    # x86Sim can leave the completed swap file behind on an overlay mount.
    replacements=("${store%.csstore}"\(*~\).csstore)
    if (( ${#replacements[@]} != 1 )); then
      echo "Could not find the updated simulator store ${store##*/}." >&2
      exit 1
    fi
    source=${replacements[0]}
  fi
  if [[ $(head -c 4 "$source") != bdsl ]] || ! grep -aFq -- "$runtime" "$source"; then
    echo "The simulator store ${source##*/} is missing its final runtime path." >&2
    exit 1
  fi
  install -m 0660 "$source" "$stage/${store##*/}"
done
tar --zstd -cf "$seed" -C "$stage" "${stores[0]##*/}" "${stores[1]##*/}"
mv -f -- "$seed" "$root/ios-launch-services-seed.tar.zst"

# The builder has finished with its scratch mounts. Detach them before Boat
# scans the filesystem for the saved device template.
while IFS= read -r mount; do
  sudo -n umount -l -- "$mount"
done < <(findmnt -rn -o TARGET | awk -v prefix="$scratch/" 'index($0, prefix) == 1' | LC_ALL=C sort -r)
nbd_owner="$scratch/ios-runtime/nbd-client.pid"
if [[ -s "$nbd_owner" && $(cat /sys/block/nbd0/pid 2>/dev/null || true) == $(<"$nbd_owner") ]]; then
  sudo -n nbd-client -d /dev/nbd0
fi
systemctl --user stop disposabl-iphone-runtime
