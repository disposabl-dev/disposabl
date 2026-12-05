#!/usr/bin/env bash
# Bake or restore a private nested VM with the real iPhone 17 running.
set -euo pipefail
umask 077

root=/opt/disposabl-nested-duo
assets=/opt/disposabl-devices
state=${DISPOSABL_CHECKPOINT_STATE:-/var/tmp/disposabl-nested-duo-$(id -u)}
mode=${1:?Specify configure or bake}
[[ "$mode" == configure || "$mode" == bake ]]
shift
memory_mib=6144
if [[ -s "$root/memory-mib" ]]; then memory_mib=$(<"$root/memory-mib"); fi

if [[ "$mode" == configure ]]; then
  launcher=${1:?Specify the generated iPhone device launcher}
  control=${2:?Specify the QEMU control program}
  mount_dir=$(mktemp -d /var/tmp/disposabl-nested-configure.XXXXXX)
  cleanup_mount() {
    if mountpoint -q "$mount_dir"; then sudo -n umount "$mount_dir"; fi
    rmdir "$mount_dir"
  }
  trap cleanup_mount EXIT
  sudo -n mount -o loop "$root/guest.ext4" "$mount_dir"
  sudo -n rsync -aHAX --numeric-ids --exclude='/android/' --exclude='/runtime-parts/' \
    --exclude='/ios-runtime-boot.bin' --exclude='/android-ndk.sqsh' --exclude='/exact-kit.sqsh' \
    "$assets/" "$mount_dir$assets/"
  sudo -n rsync -aHAX --numeric-ids /opt/x86sim/ "$mount_dir/opt/x86sim/"
  # QEMU exposes the same immutable runtime as a virtio disk to the guest.
  sudo -n install -d -o 1000 -g 1000 "$mount_dir$assets/runtime-parts" "$mount_dir/home/user/.local/bin"
  sudo -n install -m 0755 -o 1000 -g 1000 "$launcher" "$mount_dir/home/user/.local/bin/disposabl-device"
  sudo -n python3 - "$mount_dir/home/user/.local/bin/disposabl-device" <<'PYTHON'
from pathlib import Path
import sys
path = Path(sys.argv[1])
source = path.read_text()
marker = "ios_mount_runtime_parts() {"
assert source.count(marker) == 1
path.write_text(source.replace(marker, marker + '''
  if [[ -b /dev/vdb ]]; then
    sudo -n mount -t squashfs -o ro,threads=4 /dev/vdb "$1/lower"
    return
  fi
'''))
PYTHON
  sudo -n tee "$mount_dir/etc/systemd/system/disposabl-duo.service" >/dev/null <<'UNIT'
[Unit]
Description=Boot the iPhone 17 for an immutable checkpoint
Wants=qemu-guest-agent.service
Requires=user@1000.service
After=user@1000.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/disposabl-duo iphone-duo start
TimeoutStartSec=600

[Install]
WantedBy=multi-user.target
UNIT
  sudo -n tee "$mount_dir/usr/local/bin/disposabl-duo" >/dev/null <<'GUEST'
#!/usr/bin/env bash
exec runuser -u user -- env HOME=/home/user XDG_RUNTIME_DIR=/run/user/1000 \
  DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
  AGENT_SIM_WATCH=0 DISPOSABL_IOS_WAIT_TIMEOUT=480 \
  /home/user/.local/bin/disposabl-device "$@"
GUEST
  sudo -n chmod 0755 "$mount_dir/usr/local/bin/disposabl-duo"
  sudo -n systemctl --root "$mount_dir" enable disposabl-duo.service
  install -m 0755 "$0" "$root/launch.sh"
  install -m 0644 "$control" "$root/control.py"
  qemu-system-x86_64 -machine help | awk '$1 ~ /^pc-q35-[0-9]/ {print $1; exit}' > "$root/machine"
  df -h "$mount_dir"
  echo 'Nested iPhone 17 root configured'
  exit 0
fi

mkdir -p "$state"
exec 9>"$state/start.lock"
flock -n 9
launch_started=$SECONDS
qemu_pid=
nbd_pid=
cleanup() {
  for pid in "$qemu_pid" "$nbd_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  rm -f "$state/"{qmp.sock,qga.sock,runtime.sock}
}
trap cleanup EXIT
rm -f "$state/"{qmp.sock,qga.sock,runtime.sock}
nbdkit -f -r -U "$state/runtime.sock" python "$assets/runtime-parts.py" \
  dir="$assets/runtime-parts" "image-size=$(<"$assets/runtime-parts.bytes")" >"$state/nbdkit.log" 2>&1 &
nbd_pid=$!
deadline=$((SECONDS + 55))
until [[ -S "$state/runtime.sock" ]]; do
  if ((SECONDS >= deadline)) || ! kill -0 "$nbd_pid" 2>/dev/null; then cat "$state/nbdkit.log" >&2; exit 1; fi
  sleep 0.1
done

machine=$(<"$root/machine"),accel=kvm
printf 'Nested Duo block devices staged in %ss from launcher start\n' "$((SECONDS - launch_started))"
date -u +'%Y-%m-%dT%H:%M:%S.%NZ nested Duo QEMU start'
started=$SECONDS
qemu-system-x86_64 -machine "$machine" -cpu EPYC-v3,svm=off,rdseed=off,enforce \
  -m "$memory_mib" -smp 4 -nodefaults -no-reboot -nographic -nic none \
  -kernel "$root/kernel" -initrd "$root/initrd" \
  -append 'root=/dev/vda rw console=ttyS0 panic=1 systemd.unit=multi-user.target' \
  -drive "if=none,id=duo-root,file=$root/guest.ext4,format=raw,cache=none" \
  -device virtio-blk-pci,drive=duo-root \
  -blockdev "driver=nbd,node-name=duo-runtime,server.type=unix,server.path=$state/runtime.sock,read-only=on" \
  -device virtio-blk-pci,drive=duo-runtime \
  -device virtio-serial-pci \
  -chardev "socket,path=$state/qga.sock,server=on,wait=off,id=qga" \
  -device virtserialport,chardev=qga,name=org.qemu.guest_agent.0 \
  -qmp "unix:$state/qmp.sock,server=on,wait=off" -serial "file:$state/serial.log" \
  >"$state/qemu.log" 2>&1 &
qemu_pid=$!

control_socket() { python3 "$root/control.py" "$state/$1.sock" "${@:2}"; }
wait_for_phone() {
  local deadline=$((SECONDS + $1))
  until timeout 8 python3 "$root/control.py" "$state/qga.sock" exec /usr/local/bin/disposabl-duo iphone-duo ready >/dev/null 2>&1; do
    if ((SECONDS >= deadline)) || ! kill -0 "$qemu_pid" 2>/dev/null; then
      tail -n 30 "$state/"{serial,qemu,nbdkit}.log >&2 || true
      timeout 12 python3 "$root/control.py" "$state/qga.sock" exec /usr/bin/journalctl -u disposabl-duo --no-pager -n 35 >&2 || true
      return 1
    fi
    sleep 1
  done
}
wait_for_phone 480
printf 'Nested Duo reached home, touch and app service in %ss after QEMU start\n' "$((SECONDS - started))"
guest_boot=$(control_socket qga exec /bin/cat /proc/sys/kernel/random/boot_id)
guest_device=$(control_socket qga exec /bin/bash -c 'cat /opt/disposabl-devices/ios/x86sim/var/device-a64-disposabl-duo/{model,runtime}')
grep -Fqx 'iPhone 17' <<<"$guest_device"
grep -Eq -- '-24B8117-arm64$' <<<"$guest_device"

if [[ "$memory_mib" == 8192 ]]; then
  translator_state=$(control_socket qga exec /bin/bash -c '
    /usr/local/bin/disposabl-duo iphone-duo aot-status | jq -c "{image,image_present,translator_mismatch}"
  ')
  printf 'Nested Duo translation cache %s\n' "$translator_state"
  if ! jq -e '.image_present and .translator_mismatch == null' <<<"$translator_state" >/dev/null; then
    control_socket qga exec /usr/local/bin/disposabl-duo iphone-duo stop
    control_socket qga exec /bin/bash -c '
      base=/opt/disposabl-devices
      build=$(cat "$base/x86sim-version.txt")
      data="$base/ios/x86sim"
      cache=/var/tmp/disposabl-devices-1000/xdg-cache
      exec runuser -u user -- env HOME=/home/user XDG_RUNTIME_DIR=/run/user/1000 \
        XDG_DATA_HOME="$base/ios" X86SIM_DATA="$data" XDG_CACHE_HOME="$cache" \
        X86SIM_CACHE="$cache/x86sim" X86SIM_SCRATCH="$cache/x86sim" \
        "$base/agent-sim-home/x86sim-$build/AppRun" aot --device "$data/var/device-a64-disposabl-duo" \
        update --workers 2
    '
    control_socket qga exec /bin/bash -c '
      /usr/local/bin/disposabl-duo iphone-duo aot-status | jq -e "{image,image_present,translator_mismatch} | select(.image_present and .translator_mismatch == null)"
    '
    control_socket qga exec /usr/bin/systemctl start --no-block disposabl-duo.service
    wait_for_phone 480
  fi
fi
# Prove the user app is absent and let Launch Services finish initializing
# before freezing the guest.
control_socket qga exec /usr/local/bin/disposabl-duo iphone-duo sim apps > "$root/bake-apps.txt"
grep -Fq 'no apps installed yet' "$root/bake-apps.txt" || {
  echo 'The checkpoint phone contains a user app' >&2
  exit 1
}
printf '%s\n' "$guest_boot" > "$root/boot-id"
control_socket qga exec /bin/sync
control_socket qmp export "$root/guest-memory.part.zst"
zstd -tq "$root/guest-memory.part.zst"
mv -f "$root/guest-memory.part.zst" "$root/guest-memory.zst"
kill "$qemu_pid"
wait "$qemu_pid" || true
qemu_pid=
qemu-img convert -c -f raw -O qcow2 "$root/guest.ext4" "$root/guest.qcow2.part"
qemu-img check -q -f qcow2 "$root/guest.qcow2.part"
mv -f "$root/guest.qcow2.part" "$root/guest.qcow2"
stat -c '%n %s bytes' "$root/guest-memory.zst" "$root/guest.qcow2"
echo 'Private nested iPhone 17 checkpoint captured'
