export const deviceLauncher = (r2BaseUrl: string) => `#!/usr/bin/env bash
set -euo pipefail

platform=\${1:-}
case "$platform" in
  android|iphone-duo) ;;
  *) echo 'Usage: disposabl-device android|iphone-duo cache|start|status|adb|sim' >&2; exit 2 ;;
esac
action=\${2:-start}
shift "$(( $# >= 2 ? 2 : 1 ))"
slot="device-$platform"
root="$HOME/.cache/disposabl-devices/$platform"
bundle="$root/bundle"
base='${r2BaseUrl}'
mkdir -p "$root"

if [[ ! -x "$bundle/run.sh" ]]; then
  (
    flock -w 90 9
    [[ ! -x "$bundle/run.sh" ]] || exit 0
    manifest=$(curl -fsSL --retry 1 --max-time 10 "$base/current/$slot.json")
    IFS=$'\\t' read -r prefix hash < <(printf '%s' "$manifest" | bun -e '
      const slot = process.argv[1];
      const p = await Bun.stdin.json();
      if (p.slot !== slot || typeof p.prefix !== "string" ||
          !p.prefix.startsWith("versions/" + slot + "/") ||
          !/^[0-9]{14}-[a-f0-9]{10}$/.test(p.prefix.split("/").at(-1)) ||
          p.prefix.split("/").length !== 3 ||
          typeof p.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(p.sha256)) process.exit(1);
      console.log(p.prefix + "\\t" + p.sha256);
    ' "$slot")
    stage=$(mktemp -d "$root/download.XXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    curl -fsSL --retry 2 --max-time 60 "$base/$prefix/device.tar.zst" -o "$stage/device.tar.zst"
    [[ $(sha256sum "$stage/device.tar.zst" | cut -d' ' -f1) == "$hash" ]] || {
      echo "Checksum verification failed for $platform." >&2
      exit 1
    }
    mkdir "$stage/bundle"
    zstd -dc "$stage/device.tar.zst" | tar -xf - --no-same-owner -C "$stage/bundle"
    test -x "$stage/bundle/run.sh"
    mv "$stage/bundle" "$bundle"
  ) 9>"$root/download.lock"
fi

[[ "$action" != cache ]] || exit 0
exec bash "$bundle/run.sh" "$root/state" "$action" "$@"
`;
