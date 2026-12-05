#!/usr/bin/env bash
# Run only on an uncredentialed 8-vCPU Boat image builder with the clean device seed.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
out=${1:?Provide a new output directory for the image and its range manifest}
test "$(id -u)" -eq 1000
test "$(nproc)" -eq 8
test -r /dev/kvm && test -w /dev/kvm
test -x "$HOME/.local/bin/disposabl-device"
test ! -e "$out"
mkdir -m 700 -p "$out"
here_sha=$(sha256sum "$here/bake-ios.sh" | cut -d ' ' -f 1)
printf 'RUN_READY_BUILDER_RECIPE %s\n' "$here_sha"
bash "$here/prepare-android.sh" /opt/disposabl-devices/android/sdk "$HOME/run-ready-android-v2"
bash "$here/prepare-ios.sh" 11 8192
bash "$here/bake-ios.sh" configure "$HOME/.local/bin/disposabl-device" "$here/control.py"
bash /opt/disposabl-nested-duo/launch.sh bake
bash "$here/build-image.sh" "$out/devices.sqsh" "$here"
python3 "$here/ranges.py" manifest "$out/devices.sqsh" "$out/ranges.json"
( cd "$out"; sha256sum devices.sqsh ranges.json > SHA256SUMS )
