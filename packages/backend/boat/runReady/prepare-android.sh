#!/usr/bin/env bash
# Run on an Ubuntu x86_64 builder with the SDK and runtime dependencies installed.
set -euo pipefail
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo 'Requires an x86_64 Linux builder' >&2; exit 1; }
src=${1:?usage: prepare.sh SDK_DIR NEW_OUTPUT_DIR}
out=${2:?usage: prepare.sh SDK_DIR NEW_OUTPUT_DIR}
[[ ! -e $out ]] || { echo 'Output already exists' >&2; exit 1; }
mkdir -p "$out/sdk" "$out/lib"
for p in emulator platform-tools system-images/android-37.0/default/x86_64; do
  test -f "$src/$p/source.properties"
  mkdir -p "$out/sdk/$(dirname "$p")"
  cp -a "$src/$p" "$out/sdk/$p"
done
# Include libraries loaded at runtime as well as ELF dependencies. The builder
# must use the same Ubuntu release/architecture as the target.
packages=(libpulse0 libnss3 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libasound2t64 libgl1 libegl1 libxkbcommon0 libxcb-cursor0 mesa-vulkan-drivers)
for p in "${packages[@]}"; do
  dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -qx 'install ok installed' || { echo "Builder missing $p" >&2; exit 1; }
done
copy_lib() {
  local file=$1 base
  [[ -f $file ]] || return 0
  base=${file##*/}
  if [[ -e $out/lib/$base ]]; then
    cmp -s "$file" "$out/lib/$base" || { echo "Conflicting library $base" >&2; exit 1; }
  else cp -L "$file" "$out/lib/$base"; fi
}
while IFS= read -r file; do
  case "$file" in *.so|*.so.*) copy_lib "$file";; esac
done < <(dpkg-query -L "${packages[@]}")
# Resolve transitive dependencies of binaries, plugins, and collected libraries.
for round in {1..8}; do
  before=$(find "$out/lib" -type f | wc -l)
  while IFS= read -r -d '' file; do
    while IFS= read -r lib; do
      case "${lib##*/}" in libc.so.*|libm.so.*|libpthread.so.*|libdl.so.*|librt.so.*|libresolv.so.*|libutil.so.*|ld-linux*|libgcc_s.so.*|libstdc++.so.*) continue;; esac
      copy_lib "$lib"
    done < <(ldd "$file" 2>/dev/null | awk '/=> \/|^\s*\// {for(i=1;i<=NF;i++) if ($i ~ /^\/(usr\/)?lib\//) print $i}')
  done < <(find "$out/sdk/emulator" "$out/sdk/platform-tools" "$out/lib" -type f -print0)
  after=$(find "$out/lib" -type f | wc -l)
  [[ $before == "$after" ]] && break
done
cp "$(dirname "$0")/start.sh" "$out/start.sh"
chmod +x "$out/start.sh"
( cd "$out"; find sdk lib -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS )
printf 'Prepared %s. Transfer as an immutable directory; verify SHA256SUMS on the target.\n' "$out"
