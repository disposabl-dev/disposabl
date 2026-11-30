#!/usr/bin/env bash
# Builds and publishes the compact Exact R2 repack kit + Universal SuperBases (iOS, macOS, Android)
# to Cloudflare R2 so per-app GitHub Actions runs complete in <60s with zero Rust/Swift/Gradle.
# Usage: bash .github/ci/r2-publish.sh <common|ios|macos|android>
set -euo pipefail

PART=${1:?Expected common|ios|macos|android}
: "${EXACT:?}" "${EXACT_REF:?}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
R2_PREFIX=${R2_PREFIX:-v2}

r2_upload() {
  local src=$1 dst=$2
  RCLONE_CONFIG_R2_TYPE=s3 \
  RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" \
  RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone copyto --s3-disable-checksum --s3-upload-cutoff 200M "$src" "r2:${R2_BUCKET}/${R2_PREFIX}/${dst}"
}

make_superbase_app() {
  local base_app=$1 platform=$2
  local pkgs=(
    store-update store-review camera media-capture recording
    speech-recognition speech-synthesis geolocation geocoding
    notifications photos contacts calendar local-auth
    clipboard device in-app-browser motion translation quick-actions
  )
  if [[ "$platform" != macos ]]; then
    pkgs+=(barcode-detection face-detection text-detection)
  fi

  rm -rf "$base_app"
  bun "$EXACT/scripts/exact.mjs" new "$base_app" --with ios,mac,android --name TemplateBase --bundle-id dev.disposabl.templatebase >/dev/null
  cd "$base_app"
  mkdir -p assets
  cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
  jq '.icons=[{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}] | .deploy.store.ios="0" | .deploy.store.macos="0"' app.json > /tmp/sb-app.json && mv /tmp/sb-app.json app.json

  python3 - "$EXACT" "${pkgs[@]}" > package.json <<'PY'
import json, sys
exact, pkgs = sys.argv[1], sys.argv[2:]
deps = {f"@exact/{p}": f"file:{exact}/packages/{p}" for p in pkgs}
print(json.dumps({"name": "templatebase", "private": True, "dependencies": deps}, indent=2))
PY
  bun install --silent

  # Temporarily allow EXACT_SUPERBASE_ALL_EXTS=1 in this builder's SDK checkout
  python3 - "$EXACT/js/bake/src/typescript.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "moduleInterfaces(app).filter(i=>extensions[i.name.split('/').at(-1)] === i.name)"
new = "moduleInterfaces(app).filter(i=>process.env.EXACT_SUPERBASE_ALL_EXTS==='1' || extensions[i.name.split('/').at(-1)] === i.name)"
if old in s:
    p.write_text(s.replace(old, new))
PY

  EXACT_SUPERBASE_ALL_EXTS=1 bun -e '
    const { appleImplementations, androidImplementations } = await import(process.env.EXACT + "/js/bake/src/typescript.mjs");
    const platform = process.argv[1];
    const impls = platform === "android"
      ? androidImplementations(process.cwd(), {})
      : appleImplementations(process.cwd(), platform, {}, []);
    const names = [...new Set(impls.map(x => x.extension))].sort();
    if (names.length < 15) throw new Error(`Expected >=15 native modules for ${platform}, got ${names.length}`);
    await Bun.write("base-extensions.json", JSON.stringify(names, null, 2) + "\n");
  ' "$platform"
}

WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/r2-publish.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

case "$PART" in
  common)
    STAGE="$WORK/kit"
    mkdir -p "$STAGE/sdk" "$STAGE/tools" "$STAGE/hermes" "$STAGE/apple/bin"
    rsync -a --exclude='/.git' --exclude='/target' "$EXACT/" "$STAGE/sdk/"
    "$STAGE/sdk/node_modules/.bin/tsc" --version >/dev/null
    printf '%s\n' "$EXACT_REF" > "$STAGE/EXACT_REF"

    # Build/copy exact-js-bake and exact-bake
    for bin in exact-js-bake exact-bake; do
      found=$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -maxdepth 3 -name "$bin" -type f -executable 2>/dev/null | head -n 1 || true)
      [[ -n "$found" ]] || { echo "Missing $bin in CARGO_TARGET_DIR" >&2; exit 1; }
      cp "$found" "$STAGE/tools/$bin"
    done
    if [[ -d "${HERMES_LEAN_SYS_DIR:-}" ]]; then
      cp -a "$(dirname "$HERMES_LEAN_SYS_DIR")"/* "$STAGE/hermes/" 2>/dev/null || cp -a "$HERMES_LEAN_SYS_DIR" "$STAGE/hermes/"
    elif [[ -d "$HOME/.cargo/hermes-lean-sys" ]]; then
      cp -a "$HOME/.cargo/hermes-lean-sys"/* "$STAGE/hermes/"
    fi
    if [[ -d "${EXACT_APPLE_ROOT:-}/bin" ]]; then
      cp -a "$EXACT_APPLE_ROOT/bin"/* "$STAGE/apple/bin/"
    fi
    (cd "$STAGE" && tar -cf - . | zstd -T0 -3 -o "$WORK/repack-kit-common.tar.zst")
    r2_upload "$WORK/repack-kit-common.tar.zst" "repack-kit-common.tar.zst"

    # Pack prebuilt web/wasm tools (tools.mjs keep)
    (cd "$EXACT" && bun scripts/tools.mjs keep)
    mkdir -p "$WORK/web-tools"
    [[ -d "$HOME/.cache/exact/tools" ]] && cp -a "$HOME/.cache/exact/tools" "$WORK/web-tools/tools"
    [[ -d "$HOME/.cache/exact/binaryen" ]] && cp -a "$HOME/.cache/exact/binaryen" "$WORK/web-tools/binaryen"
    (cd "$WORK/web-tools" && tar -cf - . | zstd -T0 -3 -o "$WORK/web-tools.tar.zst")
    r2_upload "$WORK/web-tools.tar.zst" "web-tools.tar.zst" ;;

  ios)
    make_superbase_app "$WORK/template-base" ios
    cd "$WORK/template-base"
    EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 bun exact.mjs ios --device --development --unsigned --archive "$WORK/ios-repack-base.ipa" --json > "$WORK/ios.json"
    r2_upload "$WORK/ios-repack-base.ipa" "bases/ios-repack-base.ipa"
    r2_upload "$WORK/template-base/base-extensions.json" "bases/ios-base-extensions.json" ;;

  macos)
    mkdir -p "$WORK/shim-bin"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/shim-bin/codesign"
    chmod +x "$WORK/shim-bin/codesign"
    export PATH="$WORK/shim-bin:$PATH"
    python3 - "$EXACT/host/apple/native-extras.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
src = p.read_text()
old = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
new = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!((ios ? (!tv && (device ? ipa && developmentArchive : !ipa)) : true) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
if old in src: p.write_text(src.replace(old, new, 1))
PY
    make_superbase_app "$WORK/template-base" macos
    cd "$WORK/template-base"
    EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 EXACT_IDENTITY=- bun exact.mjs mac --json > "$WORK/mac.json"
    cp -a "$(jq -er '.path' "$WORK/mac.json")" "$WORK/TemplateBase.app"
    (cd "$WORK" && tar -cf - TemplateBase.app | zstd -T0 -3 -o "$WORK/macos-repack-base.tar.zst")
    r2_upload "$WORK/macos-repack-base.tar.zst" "bases/macos-repack-base.tar.zst"
    r2_upload "$WORK/template-base/base-extensions.json" "bases/macos-base-extensions.json" ;;

  android)
    make_superbase_app "$WORK/template-base" android
    cd "$WORK/template-base"
    EXACT_SUPERBASE_ALL_EXTS=1 bun exact.mjs android --abis arm64-v8a --no-install --write-locks --json > "$WORK/android.json"
    cp "$(jq -er '.path' "$WORK/android.json")" "$WORK/android-repack-base.apk"
    MERGED=$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -name "AndroidManifest.xml" -path "*merged_manifest*release*processReleaseMainManifest*" 2>/dev/null | head -n 1)
    cp "$MERGED" "$WORK/base-AndroidManifest.xml"
    r2_upload "$WORK/android-repack-base.apk" "bases/android-repack-base.apk"
    r2_upload "$WORK/base-AndroidManifest.xml" "bases/base-AndroidManifest.xml"
    r2_upload "$WORK/template-base/base-extensions.json" "bases/android-base-extensions.json" ;;
  *)
    echo "Unknown part: $PART" >&2; exit 2 ;;
esac
