#!/usr/bin/env bash
# Build on the Ubuntu x86_64 checkpoint producer, after launch.sh bake.
set -euo pipefail
umask 077
output=$(realpath -m "${1:?output SquashFS path}")
pilot=$(realpath "${2:?pilot script directory}")
assets=/opt/disposabl-devices
root=/opt/disposabl-nested-duo
here=$(cd "$(dirname "$0")" && pwd)
test ! -e "$output"
stage=$(mktemp -d "$(dirname "$output")/.ios-bundle.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tree=$stage/tree
tools=$tree/host-tools
mkdir -p "$tools"/{bin,lib,firmware}
for item in kernel initrd machine disk-gib memory-mib boot-id guest.qcow2 guest-memory.zst; do
  test -s "$root/$item"
  ln "$root/$item" "$tree/$item" 2>/dev/null || cp --reflink=auto "$root/$item" "$tree/$item"
done
qemu-img check -q -f qcow2 "$tree/guest.qcow2"
qemu-img info --output=json "$tree/guest.qcow2" | python3 -c 'import json,sys; assert not json.load(sys.stdin).get("backing-filename")'
zstd -tq "$tree/guest-memory.zst"
cp "$pilot/control.py" "$tree/control.py"
cp "$here/restore.sh" "$tree/restore.sh"
cp /usr/share/seabios/bios-256k.bin /usr/share/qemu/kvmvapic.bin "$tools/firmware/"
for name in qemu-system-x86_64 qemu-img qemu-nbd zstd; do
  binary=/usr/bin/$name
  cp -L "$binary" "$tools/bin/$name.bin"
  ldd "$binary" > "$stage/ldd"
  if grep -q 'not found' "$stage/ldd"; then cat "$stage/ldd" >&2; exit 1; fi
  while read -r lib; do
    case "${lib##*/}" in libc.so.*|libm.so.*|libpthread.so.*|libdl.so.*|librt.so.*) continue ;; esac
    [[ -e "$tools/lib/${lib##*/}" ]] || cp -L "$lib" "$tools/lib/"
  done < <(awk '/=> \// {print $3}' "$stage/ldd")
  cat > "$tools/bin/$name" <<'WRAPPER'
#!/usr/bin/env bash
set -euo pipefail
tools=$(cd "$(dirname "$0")/.." && pwd)
export LD_LIBRARY_PATH="$tools/lib"
exec "$0.bin" "$@"
WRAPPER
  chmod 755 "$tools/bin/$name"
  "$tools/bin/$name" --version >/dev/null
done
# Use the same runtime bytes as the pilot, joined once during packaging.
expected_size=$(<"$assets/runtime-parts.bytes")
parts=("$assets"/runtime-parts/part-[0-9][0-9][0-9][0-9])
cat "${parts[@]}" > "$tree/runtime.sqsh"
test "$(stat -c %s "$tree/runtime.sqsh")" = "$expected_size"
test "$(sha256sum "$tree/runtime.sqsh" | cut -d' ' -f1)" = "$(<"$assets/runtime-parts.sha256")"
android_source="$HOME/run-ready-android-v2"
test -d "$android_source"
mkdir "$stage/combined"
cp -al -- "$android_source" "$stage/combined/android"
mv -- "$tree" "$stage/combined/ios"
install -m 0755 "$pilot/launch-devices.sh" "$stage/combined/launch-devices.sh"
tree="$stage/combined"
# Root owns files inside the image. Allow the unprivileged worker to
# traverse the mount and execute wrappers and their ELF binaries.
find "$tree" -type d -exec chmod 755 {} +
chmod 755 "$tree/ios/restore.sh" "$tree/ios/host-tools/bin/"*
mksquashfs "$tree" "$stage/bundle.sqsh" -noappend -comp zstd -Xcompression-level 1 -b 256K -processors 6 -no-progress -all-root \
  -action 'chmod(a+r)@type(f)'
unsquashfs -s "$stage/bundle.sqsh"
ln "$stage/bundle.sqsh" "$output"
sha256sum "$output"
