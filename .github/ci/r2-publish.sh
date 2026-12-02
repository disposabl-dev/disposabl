#!/usr/bin/env bash
# Builds and publishes the compact Exact R2 repack kit + Universal SuperBases (iOS, macOS, Android, Linux, Windows)
# + pre-warmed Exact game engine caches (all exact/game* crates) to Cloudflare R2 under versioned paths
# (strictly retaining 2 versions per platform).
# Usage: bash .github/ci/r2-publish.sh <common|ios|macos|android|linux|windows|game-web|game-android|game-ios|game-macos|game-linux|game-windows>
set -euo pipefail

PART=${1:?Expected common|ios|macos|android|linux|windows|game-*}
: "${EXACT:?}" "${EXACT_REF:?}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
R2_PREFIX=${R2_PREFIX:-v2}
R2_KEEP_VERSIONS=${R2_KEEP_VERSIONS:-2}
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
VERSION="$(date -u +%Y%m%d%H%M%S)-${EXACT_REF:0:10}"
VERSION_PREFIX="versions/${PART}/${VERSION}"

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

r2_publish_pointer_and_prune() {
  local ptr="$WORK/current-${PART}.json"
  jq -n --arg slot "$PART" --arg ver "$VERSION" --arg ref "$EXACT_REF" --arg prefix "$VERSION_PREFIX" \
    '{slot: $slot, version: $ver, ref: $ref, prefix: $prefix}' > "$ptr"
  r2_upload "$ptr" "current/${PART}.json"
  bash "$SCRIPT_DIR/r2-prune.sh" slot "$PART" "$R2_KEEP_VERSIONS"
}

make_superbase_app() {
  local base_app=$1 platform=$2
  local pkgs=()
  while IFS= read -r pkg; do
    [[ -n "$pkg" ]] && pkgs+=("$pkg")
  done < <(bun -e '
    import { readdirSync, existsSync, readFileSync } from "node:fs";
    import { resolve } from "node:path";
    const [exact, plat] = process.argv.slice(1);
    const sub = plat === "android" ? "android" : "apple";
    // Exclusions: Android @exact/push requires a per-app Firebase google-services.json;
    // macOS Vision packages import Accelerate.vecLib.BNNS unavailable in the Linux Swift cross-SDK.
    const skip = new Set(
      plat === "android" ? ["push"] :
      plat === "macos" ? ["barcode-detection", "face-detection", "text-detection"] :
      []
    );
    const out = [];
    for (const name of readdirSync(resolve(exact, "packages")).sort()) {
      if (skip.has(name)) continue;
      const f = resolve(exact, "packages", name, sub, "exact.json");
      if (!existsSync(f)) continue;
      const meta = JSON.parse(readFileSync(f, "utf8"));
      if (Array.isArray(meta.targets) && !meta.targets.includes(plat)) continue;
      out.push(name);
    }
    for (const p of out) console.log(p);
  ' "$EXACT" "$platform")
  echo "SuperBase ($platform): pre-compiling ${#pkgs[@]} @exact/* native packages"

  rm -rf "$base_app"
  bun "$EXACT/scripts/exact.mjs" new "$base_app" --with ios,mac,android --name TemplateBase --bundle-id dev.disposabl.templatebase >/dev/null
  cd "$base_app"
  mkdir -p assets
  cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
  local pubkey
  pubkey=$(bun -e 'const { generateKeyPairSync } = require("node:crypto"); console.log(generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64"));')
  jq --arg pk "$pubkey" '
    .icons = [{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}]
    | .deploy = {
        activate: "immediate",
        store: { ios: "A", macos: "A", android: "A" },
        channel: "base",
        channels: { base: "appdrop" },
        signing: { key: "ci", keys: { ci: $pk } }
      }
  ' app.json > /tmp/sb-app.json && mv /tmp/sb-app.json app.json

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
    # Enable multi-touch on web pointer controls (allow secondary touch fingers on sibling buttons/pads)
    python3 - "$STAGE/sdk/host/web-js/pointer.js" "$STAGE/sdk/host/web/input-glue.js" <<'PY'
from pathlib import Path
import sys
for fp, old, new in [
    (sys.argv[1], "if (!ev.isPrimary || s.held !== null || !enabled()) return;", "if ((!ev.isPrimary && ev.pointerType !== \"touch\") || s.held !== null || !enabled()) return;"),
    (sys.argv[2], "if (!e.isPrimary || held !== null || !el.isConnected || disabled()) return;", "if ((!e.isPrimary && e.pointerType !== \"touch\") || held !== null || !el.isConnected || disabled()) return;"),
]:
    p = Path(fp)
    if p.exists():
        s = p.read_text()
        if old in s:
            p.write_text(s.replace(old, new, 1))
PY
    "$STAGE/sdk/node_modules/.bin/tsc" --version >/dev/null
    printf '%s\n' "$EXACT_REF" > "$STAGE/EXACT_REF"

    # Copy exact-js-bake and exact-bake (from OTA tools cache or CARGO_TARGET_DIR)
    for bin in exact-js-bake exact-bake; do
      found=""
      if [[ -x "$HOME/.cache/exact/ota-tools/$EXACT_REF/$bin" ]]; then
        found="$HOME/.cache/exact/ota-tools/$EXACT_REF/$bin"
      else
        found=$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -maxdepth 3 -name "$bin" -type f -executable 2>/dev/null | head -n 1 || true)
      fi
      [[ -n "$found" ]] || { echo "Missing $bin in ota-tools or CARGO_TARGET_DIR" >&2; exit 1; }
      cp "$found" "$STAGE/tools/$bin"
    done
    if [[ -d "${HERMES_LEAN_SYS_DIR:-}" ]]; then
      cp -a "$(dirname "$HERMES_LEAN_SYS_DIR")"/* "$STAGE/hermes/" 2>/dev/null || cp -a "$HERMES_LEAN_SYS_DIR" "$STAGE/hermes/"
    elif [[ -d "$HOME/.cargo/hermes-lean-sys" ]]; then
      cp -a "$HOME/.cargo/hermes-lean-sys"/* "$STAGE/hermes/"
    fi
    if [[ -n "${EXACT_APPLE_ROOT:-}" && -d "$EXACT_APPLE_ROOT/bin" ]]; then
      cp -a "$EXACT_APPLE_ROOT/bin"/* "$STAGE/apple/bin/"
    else
      curl -fsSL https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz -o "$WORK/rcodesign.tgz"
      mkdir -p "$WORK/rcodesign"
      tar --no-same-owner -xzf "$WORK/rcodesign.tgz" --strip-components=1 -C "$WORK/rcodesign"
      install -m 755 "$(find "$WORK/rcodesign" -name rcodesign -type f -print -quit)" "$STAGE/apple/bin/rcodesign"
    fi
    if [[ ! -x "$STAGE/apple/bin/xcrun" ]]; then
      cat > "$STAGE/apple/bin/xcrun" <<'XCRUN'
#!/usr/bin/env bash
set -euo pipefail
sdk="" show_path=0
while (( $# )); do
  case "$1" in
    --sdk) sdk=$2; shift 2 ;;
    --show-sdk-path) show_path=1; shift ;;
    *) shift ;;
  esac
done
if (( show_path )); then
  case "$sdk" in
    iphoneos*) echo "${EXACT_APPLE_ROOT}/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk" ;;
    macosx*)   echo "${EXACT_APPLE_ROOT}/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk" ;;
    *)         echo "${EXACT_APPLE_SDK:-}" ;;
  esac
  exit 0
fi
exit 0
XCRUN
      chmod +x "$STAGE/apple/bin/xcrun"
    fi
    if [[ ! -x "$STAGE/apple/bin/codesign" ]]; then
      cat > "$STAGE/apple/bin/codesign" <<'CODESIGN'
#!/usr/bin/env bash
set -euo pipefail
ent="" target=""
while (( $# )); do
  case "$1" in
    --entitlements) ent=$2; shift 2 ;;
    --force|-f|--sign|-s|--timestamp*|-o|--options|--identifier)
      case "$1" in --sign|-s|-o|--options|--identifier) shift 2 ;; *) shift ;; esac ;;
    -*) shift ;;
    *) target=$1; shift ;;
  esac
done
[[ -n "$target" ]] || exit 0
if [[ -n "$ent" && -f "$ent" ]]; then
  exec rcodesign sign --entitlements-xml-path "$ent" "$target"
else
  exec rcodesign sign "$target"
fi
CODESIGN
      chmod +x "$STAGE/apple/bin/codesign"
    fi
    (cd "$STAGE" && tar -cf - . | zstd -T0 -3 -o "$WORK/repack-kit-common.tar.zst")
    r2_upload "$WORK/repack-kit-common.tar.zst" "${VERSION_PREFIX}/repack-kit-common.tar.zst"

    # Pack prebuilt web/wasm tools (already restored by setup.sh web, or build via tools.mjs keep)
    [[ -d "$HOME/.cache/exact/tools" ]] || (cd "$EXACT" && bun scripts/tools.mjs keep)
    mkdir -p "$WORK/web-tools"
    [[ -d "$HOME/.cache/exact/tools" ]] && cp -a "$HOME/.cache/exact/tools" "$WORK/web-tools/tools"
    [[ -d "$HOME/.cache/exact/binaryen" ]] && cp -a "$HOME/.cache/exact/binaryen" "$WORK/web-tools/binaryen"
    (cd "$WORK/web-tools" && tar -cf - . | zstd -T0 -3 -o "$WORK/web-tools.tar.zst")
    r2_upload "$WORK/web-tools.tar.zst" "${VERSION_PREFIX}/web-tools.tar.zst"
    r2_publish_pointer_and_prune
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      bash "$SCRIPT_DIR/game-cache.sh" publish web
    fi ;;

  ios)
    ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
    source "$ci_dir/apple-linux.sh"
    apple_linux build ios "$ci_dir"
    apple_root=${EXACT_APPLE_ROOT:-$RUNNER_TEMP/exact-apple}
    export EXACT_APPLE_SDK="$apple_root/ios" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin
    export PATH="$apple_root/bin:$apple_root/swift/usr/bin:$EXACT_APPLE_LLVM_BIN:$PATH"
    python3 - "$EXACT/host/apple/native-extras.mjs" "$EXACT/host/apple/link.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
src = p.read_text()
old = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
new = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  env.EXACT_SUPERBASE_BUILD === '1' || !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
if old in src: p.write_text(src.replace(old, new, 1))
lp = Path(sys.argv[2])
lsrc = lp.read_text()
lold = "export function linksByPlan(production, args) {\n  return production ||"
lnew = "export function linksByPlan(production, args) {\n  if (process.env.EXACT_SUPERBASE_BUILD === '1') return false;\n  return production ||"
if lold in lsrc: lp.write_text(lsrc.replace(lold, lnew, 1))
PY
    make_superbase_app "$WORK/template-base" ios
    cd "$WORK/template-base"
    EXACT_SUPERBASE_BUILD=1 EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 \
      bun exact.mjs ios --device --release --unsigned --extensions none --archive "$WORK/ios-repack-base.ipa" --json > "$WORK/ios.json"
    if unzip -l "$WORK/ios-repack-base.ipa" | grep -q "PlugIns/"; then
      echo "ERROR: ios-repack-base.ipa unexpectedly contains PlugIns/ which breaks repack!" >&2
      exit 1
    fi
    r2_upload "$WORK/ios-repack-base.ipa" "${VERSION_PREFIX}/ios-repack-base.ipa"
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/ios-base-extensions.json"
    r2_publish_pointer_and_prune
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      bash "$SCRIPT_DIR/game-cache.sh" publish ios
    fi ;;

  macos)
    ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
    source "$ci_dir/apple-linux.sh"
    apple_linux build macos "$ci_dir"
    apple_root=${EXACT_APPLE_ROOT:-$RUNNER_TEMP/exact-apple}
    export EXACT_APPLE_SDK="$apple_root/macos" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin
    export PATH="$apple_root/bin:$apple_root/swift/usr/bin:$EXACT_APPLE_LLVM_BIN:$PATH"
    mkdir -p "$WORK/shim-bin"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$WORK/shim-bin/codesign"
    chmod +x "$WORK/shim-bin/codesign"
    export PATH="$WORK/shim-bin:$PATH"
    python3 - "$EXACT/host/apple/native-extras.mjs" "$EXACT/host/apple/link.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
src = p.read_text()
old = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
new = "export const repackBase = ({ ios, tv, device, ipa, developmentArchive, distribution = false }, env = process.env) =>\n  env.EXACT_SUPERBASE_BUILD === '1' || !!(ios && !tv && (device ? ipa && developmentArchive : !ipa) && !distribution && env.EXACT_UPDATE_TRUST !== 'production' && experimental(env));"
if old in src: p.write_text(src.replace(old, new, 1))
lp = Path(sys.argv[2])
lsrc = lp.read_text()
lold = "export function linksByPlan(production, args) {\n  return production ||"
lnew = "export function linksByPlan(production, args) {\n  if (process.env.EXACT_SUPERBASE_BUILD === '1') return false;\n  return production ||"
if lold in lsrc: lp.write_text(lsrc.replace(lold, lnew, 1))
PY
    make_superbase_app "$WORK/template-base" macos
    cd "$WORK/template-base"
    EXACT_SUPERBASE_BUILD=1 EXACT_SUPERBASE_ALL_EXTS=1 EXACT_EXPERIMENTAL=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 EXACT_IDENTITY=- \
      bun exact.mjs mac --release --json > "$WORK/mac.json"
    cp -a "$(jq -er '.path' "$WORK/mac.json")" "$WORK/TemplateBase.app"
    (cd "$WORK" && tar -cf - TemplateBase.app | zstd -T0 -3 -o "$WORK/macos-repack-base.tar.zst")
    r2_upload "$WORK/macos-repack-base.tar.zst" "${VERSION_PREFIX}/macos-repack-base.tar.zst"
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/macos-base-extensions.json"
    r2_publish_pointer_and_prune
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      bash "$SCRIPT_DIR/game-cache.sh" publish macos
    fi ;;

  android)
    make_superbase_app "$WORK/template-base" android
    cd "$WORK/template-base"
    keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$WORK/ephemeral.p12" \
      -storepass android -keypass android -alias android -keyalg RSA -keysize 2048 -dname "CN=TemplateBase" -validity 365 >/dev/null 2>&1
    EXACT_SUPERBASE_ALL_EXTS=1 EXACT_UPDATE_TRUST=production EXACT_UPDATE_GENESIS=1 \
      EXACT_KEYSTORE="$WORK/ephemeral.p12" EXACT_KEYSTORE_PASSWORD=android EXACT_KEY_ALIAS=android EXACT_KEY_PASSWORD=android \
      bun exact.mjs android --release --abis arm64-v8a --no-install --write-locks --json > "$WORK/android.json"
    cp "$(jq -er '.path' "$WORK/android.json")" "$WORK/android-repack-base.apk"
    MERGED=$(find "${CARGO_TARGET_DIR:-$EXACT/target}" -name "AndroidManifest.xml" -path "*merged_manifest*release*processReleaseMainManifest*" 2>/dev/null | head -n 1)
    cp "$MERGED" "$WORK/base-AndroidManifest.xml"
    r2_upload "$WORK/android-repack-base.apk" "${VERSION_PREFIX}/android-repack-base.apk"
    r2_upload "$WORK/base-AndroidManifest.xml" "${VERSION_PREFIX}/base-AndroidManifest.xml"
    r2_upload "$WORK/template-base/base-extensions.json" "${VERSION_PREFIX}/android-base-extensions.json"
    r2_publish_pointer_and_prune
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      bash "$SCRIPT_DIR/game-cache.sh" publish android
    fi ;;

  linux|windows)
    ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
    SB_DIR="$WORK/superbase-$PART"
    mkdir -p "$SB_DIR/src"
    [[ -f "$EXACT/Cargo.lock" ]] && cp "$EXACT/Cargo.lock" "$SB_DIR/Cargo.lock"
    if [[ "$PART" == linux ]]; then
      TARGET=x86_64-unknown-linux-gnu
      BIN_NAME=TemplateBase-linux
      cat > "$SB_DIR/Cargo.toml" <<EOF
[workspace]

[package]
name = "exact-superbase-linux"
version = "0.1.0"
edition = "2021"

[[bin]]
name = "$BIN_NAME"
path = "src/main.rs"

[dependencies]
ibex2-sqlite = { path = "$EXACT/vendor/ibex/crates/ibex2-sqlite" }
exact-logic = { path = "$EXACT/logic" }
exact-linux = { path = "$EXACT/host/linux" }
exact-linux-update = { path = "$EXACT/host/linux-update" }
exact-painted = { path = "$EXACT/host/painted" }
exact-js = { path = "$EXACT/js" }
EOF
      MAIN_BODY='fn main() {
    let p = PAYLOAD.get_or_init(load_payload);
    let composed = exact_painted::Composed { packages: exact_packages(), hatches: None };
    let code = if exact_logic::exact_runner::Delivery::default().with_compat(&p.compat).store == '\''0'\'' {
        exact_linux::run_composed::<AppData>(&p.plan, &p.compat, composed)
    } else {
        exact_linux_update::run_composed::<AppData>(&p.plan, &p.compat, composed)
    };
    std::process::exit(code);
}'
    else
      TARGET=x86_64-pc-windows-msvc
      BIN_NAME=TemplateBase-windows
      source "$ci_dir/windows-linux.sh"
      windows_linux env
      cat > "$SB_DIR/Cargo.toml" <<EOF
[workspace]

[package]
name = "exact-superbase-windows"
version = "0.1.0"
edition = "2021"

[[bin]]
name = "$BIN_NAME"
path = "src/main.rs"

[dependencies]
ibex2-sqlite = { path = "$EXACT/vendor/ibex/crates/ibex2-sqlite" }
exact-logic = { path = "$EXACT/logic" }
exact-windows = { path = "$EXACT/host/windows" }
exact-painted = { path = "$EXACT/host/painted" }
exact-js = { path = "$EXACT/js" }
EOF
      MAIN_BODY='fn main() {
    let p = PAYLOAD.get_or_init(load_payload);
    let composed = exact_painted::Composed { packages: exact_packages(), hatches: None };
    let win = exact_windows::Window {
        width: p.window[0],
        height: p.window[1],
        min_width: p.window[2],
        min_height: p.window[3],
        keep_running: p.keep_running,
    };
    std::process::exit(exact_windows::run_baked::<AppData, false>(
        &p.title,
        win,
        &p.plan,
        &p.compat,
        composed,
        exact_windows::Services::default(),
    ));
}'
    fi

    cat > "$SB_DIR/src/main.rs" <<'RUST_HEAD'
#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use std::io::{Read, Seek, SeekFrom};
use std::sync::OnceLock;

const MAGIC: &[u8; 16] = b"EXACT_REPACK_V1\0";

struct Payload {
    plan: Vec<u8>,
    compat: String,
    hbc: Vec<u8>,
    app_id: String,
    title: String,
    worker: bool,
    window: [f32; 4],
    keep_running: bool,
    surfaces: Vec<(String, usize)>,
    grants: String,
}

static PAYLOAD: OnceLock<Payload> = OnceLock::new();

fn read_u64(buf: &[u8]) -> u64 {
    u64::from_le_bytes(buf.try_into().expect("u64"))
}

fn load_payload() -> Payload {
    let exe = std::env::current_exe().expect("current_exe");
    let mut f = std::fs::File::open(&exe).expect("open executable");
    let total = f.metadata().expect("exe metadata").len();
    assert!(total >= 48, "exact repack: missing trailer");
    f.seek(SeekFrom::End(-48)).expect("seek footer");
    let mut footer = [0u8; 48];
    f.read_exact(&mut footer).expect("read footer");
    assert_eq!(&footer[32..48], MAGIC, "exact repack: invalid trailer magic");
    let plan_len = read_u64(&footer[0..8]);
    let compat_len = read_u64(&footer[8..16]);
    let hbc_len = read_u64(&footer[16..24]);
    let meta_len = read_u64(&footer[24..32]);
    let payload_len = plan_len + compat_len + hbc_len + meta_len;
    assert!(total >= payload_len + 48, "exact repack: truncated payload");
    f.seek(SeekFrom::Start(total - 48 - payload_len)).expect("seek payload");
    let mut plan = vec![0u8; plan_len as usize];
    let mut compat_bytes = vec![0u8; compat_len as usize];
    let mut hbc = vec![0u8; hbc_len as usize];
    let mut meta_bytes = vec![0u8; meta_len as usize];
    f.read_exact(&mut plan).expect("read plan");
    f.read_exact(&mut compat_bytes).expect("read compat");
    f.read_exact(&mut hbc).expect("read hbc");
    f.read_exact(&mut meta_bytes).expect("read meta");
    let compat = String::from_utf8(compat_bytes).expect("compat utf8");
    let meta = String::from_utf8(meta_bytes).expect("meta utf8");
    let mut lines = meta.splitn(6, '\n');
    let app_id = lines.next().unwrap_or("app").to_owned();
    let title = lines.next().unwrap_or(&app_id).to_owned();
    let worker = lines.next().unwrap_or("0") == "1";
    let win_parts: Vec<&str> = lines.next().unwrap_or("1280,720,0,0,0").split(',').collect();
    let window = [
        win_parts.first().and_then(|s| s.parse().ok()).unwrap_or(1280.0),
        win_parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(720.0),
        win_parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(0.0),
        win_parts.get(3).and_then(|s| s.parse().ok()).unwrap_or(0.0),
    ];
    let keep_running = win_parts.get(4).copied().unwrap_or("0") == "1";
    let surfaces = lines
        .next()
        .unwrap_or("")
        .split(',')
        .filter(|s| !s.is_empty())
        .filter_map(|item| {
            let (name, arity) = item.rsplit_once(':')?;
            Some((name.to_owned(), arity.parse::<usize>().ok()?))
        })
        .collect();
    let grants = lines.next().unwrap_or("").to_owned();
    Payload { plan, compat, hbc, app_id, title, worker, window, keep_running, surfaces, grants }
}

type ExactEmbeddedData = exact_js::Placed<exact_js::Module>;

fn embedded_data() -> ExactEmbeddedData {
    let p = PAYLOAD.get().expect("payload loaded");
    let placement = if p.worker {
        exact_logic::exact_runner::Placement::Worker
    } else {
        exact_logic::exact_runner::Placement::Main
    };
    let surface_refs: Vec<(&str, usize)> = p.surfaces.iter().map(|(n, a)| (n.as_str(), *a)).collect();
    exact_js::Module::new(p.hbc.clone(), p.app_id.as_str(), p.grants.as_str())
        .with_canvas_surfaces(surface_refs.as_slice())
        .placed(placement)
}

exact_logic::configured!(AppData, ExactEmbeddedData, || {
    ibex2_sqlite::link();
    let p = PAYLOAD.get().expect("payload loaded");
    exact_logic::Swappable::off(embedded_data()).named(&p.app_id)
});
RUST_HEAD
    bun -e '
      import { readdirSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
      import { resolve } from "node:path";
      const [exact, part, rsOut, jsonOut] = process.argv.slice(1);
      const exts = [];
      let rs = "\n";
      let entries = "";
      for (const name of readdirSync(resolve(exact, "packages")).sort()) {
        const f = resolve(exact, "packages", name, part, "exact.json");
        if (!existsSync(f)) continue;
        const meta = JSON.parse(readFileSync(f, "utf8"));
        if (!meta?.sources?.rust?.[0] || !meta?.class) continue;
        const root = realpathSync(resolve(exact, "packages", name, part, meta.sources.rust[0]));
        const modName = "exact_package_" + name.replace(/[^a-zA-Z0-9]/g, "_");
        rs += `#[path = ${JSON.stringify(root)}]\n#[allow(dead_code, missing_docs, unused_imports, clippy::all)]\nmod ${modName};\n`;
        entries += `        exact_painted::package::Entry::of::<${modName}::${meta.class}>(${JSON.stringify(name)}),\n`;
        exts.push(name);
      }
      rs += "fn exact_packages() -> Vec<exact_painted::package::Entry> {\n    vec![\n" + entries + "    ]\n}\n";
      writeFileSync(rsOut, rs);
      writeFileSync(jsonOut, JSON.stringify(exts, null, 2) + "\n");
      console.log(`SuperBase (${part}): pre-compiling ${exts.length} native @exact/* packages (${exts.join(", ")})`);
    ' "$EXACT" "$PART" "$SB_DIR/src/packages.rs" "$WORK/${PART}-base-extensions.json"
    cat "$SB_DIR/src/packages.rs" >> "$SB_DIR/src/main.rs"
    printf '\n%s\n' "$MAIN_BODY" >> "$SB_DIR/src/main.rs"
    # Carry Exact's [patch.crates-io] vendor overrides (taffy, parley, fontique, accesskit_windows, wgpu-hal)
    python3 - "$EXACT/Cargo.toml" "$EXACT" >> "$SB_DIR/Cargo.toml" <<'PY'
import re, sys
from pathlib import Path
src = Path(sys.argv[1]).read_text()
exact = sys.argv[2]
m = re.search(r'(?ms)^\[patch\.crates-io\]\n.*?(?=^\[|\Z)', src)
if m:
    block = re.sub(r'path\s*=\s*"([^"]+)"', lambda x: f'path = "{exact}/{x.group(1)}"', m.group(0))
    print("\n" + block.strip() + "\n")
PY

    pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
    cargo +"$pin" build --release --manifest-path "$SB_DIR/Cargo.toml" --target "$TARGET" \
      --config 'profile.release.lto="off"' --config 'profile.release.codegen-units=16'
    OUT_DIR="$WORK/${PART}-repack-base"
    mkdir -p "$OUT_DIR"
    if [[ "$PART" == linux ]]; then
      cp "${CARGO_TARGET_DIR:-$SB_DIR/target}/$TARGET/release/$BIN_NAME" "$OUT_DIR/$BIN_NAME"
      chmod +x "$OUT_DIR/$BIN_NAME"
      cp "$WORK/linux-base-extensions.json" "$OUT_DIR/linux-base-extensions.json"
      (cd "$WORK" && tar -cf - "${PART}-repack-base" | zstd -T0 -3 -o "$WORK/linux-repack-base.tar.zst")
      r2_upload "$WORK/linux-repack-base.tar.zst" "${VERSION_PREFIX}/linux-repack-base.tar.zst"
      r2_upload "$WORK/linux-base-extensions.json" "${VERSION_PREFIX}/linux-base-extensions.json"
      r2_publish_pointer_and_prune
    else
      cp "${CARGO_TARGET_DIR:-$SB_DIR/target}/$TARGET/release/${BIN_NAME}.exe" "$OUT_DIR/${BIN_NAME}.exe"
      cp "$WORK/windows-base-extensions.json" "$OUT_DIR/windows-base-extensions.json"
      mkdir -p "$OUT_DIR/redist"
      crt_dir=$(find "${VCToolsRedistDir:?}" -type f -iname vcruntime140.dll -path '*/x64/*' -print -quit | xargs -r dirname)
      [[ -n "$crt_dir" ]] || { echo "Missing VC++ x64 redistributable DLLs" >&2; exit 1; }
      cp "$crt_dir"/*.dll "$OUT_DIR/redist/"
      (cd "$WORK" && tar -cf - "${PART}-repack-base" | zstd -T0 -3 -o "$WORK/windows-repack-base.tar.zst")
      r2_upload "$WORK/windows-repack-base.tar.zst" "${VERSION_PREFIX}/windows-repack-base.tar.zst"
      r2_upload "$WORK/windows-base-extensions.json" "${VERSION_PREFIX}/windows-base-extensions.json"
      r2_publish_pointer_and_prune
    fi
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      bash "$SCRIPT_DIR/game-cache.sh" publish "$PART"
    fi ;;

  game-web|game-android|game-ios|game-macos|game-linux|game-windows)
    bash "$SCRIPT_DIR/game-cache.sh" publish "${PART#game-}" "$PART" ;;
  *)
    echo "Unknown part: $PART" >&2; exit 2 ;;
esac
