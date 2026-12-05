#!/usr/bin/env bash
# Run from the immutable bundle mounted at any path. State belongs to this run.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")" && pwd)
state=$(realpath -m "${DISPOSABL_CHECKPOINT_STATE:?set a short writable per-worker state directory}")
mode=${1:-restore}
if [[ $mode == guest ]]; then
  shift
  exec python3 "$root/control.py" "$state/qga.sock" "$@"
fi
[[ $mode == restore && -r /dev/kvm && -w /dev/kvm ]]
[[ $root != *','* && $state != *','* && ${#state} -le 85 ]]
export PATH="$root/host-tools/bin:$PATH"
mkdir -p "$state"
exec 9>"$state/start.lock"
flock -n 9
rm -f "$state/"{qmp.sock,qga.sock,runtime.sock,ready}
nbd_pid=
qemu_pid=
cleanup() {
  for pid in "$qemu_pid" "$nbd_pid"; do
    if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  rm -f "$state/"{qmp.sock,qga.sock,runtime.sock,ready}
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
qemu-nbd --read-only --persistent --format=raw --socket="$state/runtime.sock" "$root/runtime.sqsh" >"$state/nbd.log" 2>&1 &
nbd_pid=$!
deadline=$((SECONDS + 20))
until [[ -S "$state/runtime.sock" ]]; do
  if ((SECONDS >= deadline)) || ! kill -0 "$nbd_pid" 2>/dev/null; then cat "$state/nbd.log" >&2; exit 1; fi
  sleep 0.1
done
# Always resume the immutable disk/RAM pair together.
qemu-img create -q -f qcow2 -F qcow2 -b "$root/guest.qcow2" "$state/guest-overlay.pending"
mv "$state/guest-overlay.pending" "$state/guest-overlay.qcow2"
export DISPOSABL_RAM_STREAM="$root/guest-memory.zst"
qemu-system-x86_64 -machine "$(<"$root/machine"),accel=kvm" -cpu EPYC-v3,svm=off,rdseed=off,enforce \
  -m "$(<"$root/memory-mib")" -smp 4 -nodefaults -no-reboot -nographic -nic none \
  -L "$root/host-tools/firmware" -kernel "$root/kernel" -initrd "$root/initrd" \
  -append 'root=/dev/vda rw console=ttyS0 panic=1 systemd.unit=multi-user.target' \
  -drive "if=none,id=duo-root,file=$state/guest-overlay.qcow2,format=qcow2,cache=writeback" \
  -device virtio-blk-pci,drive=duo-root \
  -blockdev "driver=nbd,node-name=duo-runtime,server.type=unix,server.path=$state/runtime.sock,read-only=on" \
  -device virtio-blk-pci,drive=duo-runtime -device virtio-serial-pci \
  -chardev "socket,path=$state/qga.sock,server=on,wait=off,id=qga" \
  -device virtserialport,chardev=qga,name=org.qemu.guest_agent.0 \
  -qmp "unix:$state/qmp.sock,server=on,wait=off" -serial "file:$state/serial.log" \
  -incoming 'exec:zstd -qdc "$DISPOSABL_RAM_STREAM"' >"$state/qemu.log" 2>&1 &
qemu_pid=$!
control() { python3 "$root/control.py" "$state/$1.sock" "${@:2}"; }
control qmp resume
deadline=$((SECONDS + 120))
until timeout 8 python3 "$root/control.py" "$state/qga.sock" exec /usr/local/bin/disposabl-duo iphone-duo ready; do
  if ((SECONDS >= deadline)) || ! kill -0 "$qemu_pid" 2>/dev/null; then tail -30 "$state/"{qemu,serial}.log >&2; exit 1; fi
  sleep 0.5
done
boot=$(control qga exec /bin/cat /proc/sys/kernel/random/boot_id)
[[ $boot == "$(<"$root/boot-id")" ]]
printf '%s\n' "$boot" > "$state/ready"
wait "$qemu_pid"
