#!/usr/bin/env bash
# Fast Cloudflare R2 repack-kit bootstrapper for GitHub Actions & Boat CI.
# Downloads the compact common kit (~100 MB) + requested platform base(s) in parallel (~3-5s on GHA).
# Usage: bash .github/ci/r2-kit.sh <all|web|android|ios|macos|linux|windows|game-web> [kit-dir]
set -euo pipefail

TARGET=${1:?Expected all|web|android|ios|macos|linux|windows|game-web}
KIT_DIR=${2:-${RUNNER_TEMP:-/tmp}/exact-r2-kit}
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}

mkdir -p "$KIT_DIR" "$KIT_DIR/bases"

fetch_stream() {
  local url=$1 dest=$2
  curl -fsSL --retry 3 --connect-timeout 10 "$url" -o "$dest"
}

# Resolve the immutable versioned base URL for a slot via current/<slot>.json (falling back to legacy flat paths).
r2_slot_base() {
  local slot=$1 legacy=${2:-} ptr prefix
  ptr=$(curl -fsSL --max-time 5 "$R2_BASE/current/${slot}.json" 2>/dev/null || true)
  prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
  if [[ -n "$prefix" ]]; then
    echo "$R2_BASE/$prefix"
  elif [[ -n "$legacy" ]]; then
    echo "$R2_BASE/$legacy"
  else
    echo "$R2_BASE"
  fi
}

pids=()

# 1. Common repack kit + prebuilt web tools (share the same `common` version pointer)
if [[ ! -f "$KIT_DIR/.common-ready" || ! -f "$KIT_DIR/.web-tools-ready" ]]; then
  COMMON_BASE=$(r2_slot_base common)
fi

if [[ ! -f "$KIT_DIR/.common-ready" ]]; then
  (
    curl -fsSL --retry 3 --connect-timeout 10 "$COMMON_BASE/repack-kit-common.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR"
    touch "$KIT_DIR/.common-ready"
  ) &
  pids+=("$!")
fi

# 1b. Web prebuilt tools (contract/wasm/binaryen -> ~/.cache/exact/tools)
if [[ ! -f "$KIT_DIR/.web-tools-ready" ]]; then
  (
    mkdir -p "$KIT_DIR/web-tools"
    if curl -fsSL --retry 2 --connect-timeout 8 "$COMMON_BASE/web-tools.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/web-tools" 2>/dev/null; then
      touch "$KIT_DIR/.web-tools-ready"
    fi
  ) &
  pids+=("$!")
fi

# 2. Platform repack bases in parallel
need() { [[ "$TARGET" == all || "$TARGET" == *"$1"* ]]; }

# 2a. Pre-warmed Exact game-web cache (pulled when `game` is in app.json or requested explicitly)
if ( [[ "$TARGET" == *"game-web"* || "${EXACT_GAME_CACHE:-0}" == 1 ]] ) && [[ ! -f "$KIT_DIR/.game-web-ready" ]]; then
  (
    ptr=$(curl -fsSL --max-time 8 "$R2_BASE/current/game-web.json" 2>/dev/null || true)
    prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
    game_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
    common_ref=$(curl -fsSL --max-time 5 "$R2_BASE/current/common.json" 2>/dev/null | jq -r '.ref // empty' 2>/dev/null || true)
    if [[ -n "$prefix" && ( -z "$common_ref" || -z "$game_ref" || "$game_ref" == "$common_ref" ) ]]; then
      if curl -fsSL --retry 3 --connect-timeout 10 "$R2_BASE/$prefix/game-web.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$HOME" 2>/dev/null; then
        touch "$KIT_DIR/.game-web-ready"
      fi
    fi
  ) &
  pids+=("$!")
fi

if need android && [[ ! -s "$KIT_DIR/bases/android-repack-base.apk" ]]; then
  (
    base=$(r2_slot_base android bases)
    fetch_stream "$base/android-repack-base.apk" "$KIT_DIR/bases/android-repack-base.apk" & p1=$!
    fetch_stream "$base/base-AndroidManifest.xml" "$KIT_DIR/bases/base-AndroidManifest.xml" & p2=$!
    (curl -fsSL --max-time 5 "$base/android-base-extensions.json" -o "$KIT_DIR/bases/android-base-extensions.json" 2>/dev/null || echo '[]' > "$KIT_DIR/bases/android-base-extensions.json") & p3=$!
    wait "$p1" "$p2" "$p3"
  ) &
  pids+=("$!")
fi

if need ios && [[ ! -s "$KIT_DIR/bases/ios-repack-base.ipa" ]]; then
  (
    base=$(r2_slot_base ios bases)
    fetch_stream "$base/ios-repack-base.ipa" "$KIT_DIR/bases/ios-repack-base.ipa" & p1=$!
    (curl -fsSL --max-time 5 "$base/ios-base-extensions.json" -o "$KIT_DIR/bases/ios-base-extensions.json" 2>/dev/null || echo '[]' > "$KIT_DIR/bases/ios-base-extensions.json") & p2=$!
    wait "$p1" "$p2"
  ) &
  pids+=("$!")
fi

if need macos && [[ ! -d "$KIT_DIR/bases/TemplateBase.app" ]]; then
  (
    base=$(r2_slot_base macos bases)
    (curl -fsSL --retry 3 --connect-timeout 10 "$base/macos-repack-base.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR/bases") & p1=$!
    (curl -fsSL --max-time 5 "$base/macos-base-extensions.json" -o "$KIT_DIR/bases/macos-base-extensions.json" 2>/dev/null || echo '[]' > "$KIT_DIR/bases/macos-base-extensions.json") & p2=$!
    wait "$p1" "$p2"
  ) &
  pids+=("$!")
fi

if need linux && [[ ! -x "$KIT_DIR/bases/linux-repack-base/TemplateBase-linux" ]]; then
  (
    base=$(r2_slot_base linux bases)
    curl -fsSL --retry 2 --connect-timeout 8 "$base/linux-repack-base.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/bases" 2>/dev/null || true
    curl -fsSL --max-time 5 "$base/linux-base-extensions.json" -o "$KIT_DIR/bases/linux-base-extensions.json" 2>/dev/null || true
  ) &
  pids+=("$!")
fi

if need windows && [[ ! -s "$KIT_DIR/bases/windows-repack-base/TemplateBase-windows.exe" ]]; then
  (
    base=$(r2_slot_base windows bases)
    curl -fsSL --retry 2 --connect-timeout 8 "$base/windows-repack-base.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/bases" 2>/dev/null || true
    curl -fsSL --max-time 5 "$base/windows-base-extensions.json" -o "$KIT_DIR/bases/windows-base-extensions.json" 2>/dev/null || true
  ) &
  pids+=("$!")
fi

for pid in "${pids[@]}"; do wait "$pid"; done

# Unify the SDK realpath with setup.sh ($HOME/work/_temp/exact-sdk) so generated
# .exact/shells/Cargo.toml paths are byte-identical between fast OTA plans and fallback builds.
EXACT_CANONICAL="$HOME/work/_temp/exact-sdk"
if [[ -d "$KIT_DIR/sdk" && ! -L "$KIT_DIR/sdk" && ! -d "$EXACT_CANONICAL/.git" ]]; then
  mkdir -p "$HOME/work/_temp"
  rm -rf "$EXACT_CANONICAL"
  mv "$KIT_DIR/sdk" "$EXACT_CANONICAL"
  ln -sfn "$EXACT_CANONICAL" "$KIT_DIR/sdk"
fi
EXACT_EXPORT="$KIT_DIR/sdk"
[[ -d "$EXACT_CANONICAL" && ! -d "$EXACT_CANONICAL/.git" ]] && EXACT_EXPORT="$EXACT_CANONICAL"

# Enable multi-touch on web pointer controls (allow secondary touch fingers on sibling buttons/pads)
python3 - "$KIT_DIR/sdk/host/web-js/pointer.js" "$KIT_DIR/sdk/host/web/input-glue.js" <<'PY'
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

# Allow apps with strings/*.json localizations AND apps whose @exact/* packages are a subset of our Universal SuperBase to repack cleanly!
if [[ -f "$KIT_DIR/sdk/host/apple/repack.mjs" ]]; then
  python3 - "$KIT_DIR/sdk/host/apple/repack.mjs" "$KIT_DIR/bases/ios-base-extensions.json" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
ext_file = sys.argv[2]
s = p.read_text()
old1 = "export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, ...inputs }) => inputs;"
new1 = "export const withoutApp = ({ app: _app, icons: _icons, grantCeiling: _c, rustGrants: _r, javascriptGrants: _j, localizations: _loc, grantPurposes: _gp, keys: _k, typescriptModule: _tm, ...inputs }) => inputs;"
if old1 in s:
    s = s.replace(old1, new1, 1)
old_env = "  let env = withHostDeployment({ ...process.env, ...developmentBuildEnv(), EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, 'development').ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development') refuse('only a development archive repacks');"
new_env = "  const _trust = process.env.EXACT_UPDATE_TRUST || 'development';\n  let env = withHostDeployment({ ...process.env, ...(_trust === 'production' ? {} : developmentBuildEnv()), EXACT_UPDATE_TRUST: _trust, EXACT_WIDGET_GALLERY: '0', SDKROOT: sdk, MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET || HOST_MACOS, IPHONEOS_DEPLOYMENT_TARGET: compiledTargets(app, _trust).ios, EXACT_APPLE_LINK: 'all' });\n  if (env.EXACT_UPDATE_TRUST && env.EXACT_UPDATE_TRUST !== 'development' && process.env.EXACT_REPACK_ALLOW_PRODUCTION !== '1') refuse('only a development archive repacks');"
if old_env in s:
    s = s.replace(old_env, new_env, 1)
s = s.replace("trust: 'development' });", "trust: env.EXACT_UPDATE_TRUST || 'development' });")
old_done = "    console.log(`host/apple: ${ipa}"
new_done = "    if (env.EXACT_UPDATE_TRUST === 'production' && process.env.EXACT_REPACK_RECEIPT_HELPER) {\n      const { writeRepackBuildReceipt } = await import(process.env.EXACT_REPACK_RECEIPT_HELPER);\n      await writeRepackBuildReceipt({ app, platform: 'ios', target: TARGET, bakedDir: baked, artifactPath: resolve(ipa), env });\n    }\n    console.log(`host/apple: ${ipa}"
if old_done in s:
    s = s.replace(old_done, new_done, 1)
old2 = "    if (baseReceipt.build.nativeExtras !== extras) refuse('the app\\'s Swift module inputs changed (a package use or import, data words, or the theme of an app with Swift)');"
new2 = f"""    if (baseReceipt.build.nativeExtras !== extras) {{
      const baseExts = existsSync({ext_file!r}) ? new Set(JSON.parse(readFileSync({ext_file!r}, 'utf8'))) : new Set();
      const mods = app.modulesFor('ios');
      const {{ appleImplementations }} = await import('../../js/bake/src/typescript.mjs');
      const impls = appleImplementations(app.dir, 'ios', graph.extensions ?? {{}}, graph.contractSources ?? []);
      const hasCustomSwift = (mods.apple?.length ?? 0) > 0 || (mods.frameworks?.length ?? 0) > 0 || existsSync(resolve(app.dir, 'app.forma')) || Boolean(app.manifest?.data?.length);
      const unknownExt = impls.find(x => !baseExts.has(x.extension))?.extension;
      if (hasCustomSwift || unknownExt || baseExts.size === 0) {{
        refuse(unknownExt ? `extension ${{unknownExt}} is not pre-compiled in the universal iOS base` : 'the app\\'s custom Swift/forma/data inputs require a full build');
      }}
    }}"""
if old2 in s:
    s = s.replace(old2, new2, 1)
# Avoid `{ ...app }` eagerly triggering the `app.rust` getter (which runs `cargo metadata` / `rustup` toolchain download during zero-Rust repack!)
s = s.replace("{ ...app, id: app.id, widgetTV: false, widgetHost: false }", "Object.assign(Object.create(app), { id: app.id, widgetTV: false, widgetHost: false })")
s = s.replace("{ ...app, id: baseId }", "Object.assign(Object.create(app), { id: baseId })")
old_rcpt_pat = r"const written = receipt\([^\n]+\n\s*writeFileSync\(resolve\(bundle, 'receipt\.json'\),[^\n]+;"
new_rcpt = "if (process.env.EXACT_REPACK_FAST_RECEIPT === '1') { writeFileSync(resolve(bundle, 'receipt.json'), JSON.stringify({ exact: 1, compatibilityId: compat.id, repackedFrom: baseCompat.id }) + '\\n'); } else { const written = receipt(app, { compatibilityId: compat.id, build, composition: baseReceipt.composition, platform: 'ios', target: TARGET, sdk, identity: '-', profile: null, entitlements: readFileSync(ent, 'utf8'), gpu: null, development: null, repackedFrom: baseCompat.id }); writeFileSync(resolve(bundle, 'receipt.json'), whole ? written : shippedReceipt(written)); }"
import re
s = re.sub(old_rcpt_pat, lambda _m: new_rcpt, s, count=1)
p.write_text(s)
PY
fi

# Guard settleLock during zero-Rust repack so infoPlist/entitlements never trigger a 20s rustup toolchain download!
if [[ -f "$KIT_DIR/sdk/scripts/app-shells.mjs" ]]; then
  python3 - "$KIT_DIR/sdk/scripts/app-shells.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "function settleLock("
new = "function settleLock_UNUSED("
for pat in ("function settleLock(", "export function settleLock("):
    if pat in s:
        idx = s.index(pat)
        brace = s.index("{", idx)
        s = s[:brace+1] + " if (process.env.EXACT_REPACK_NO_RUST === '1') return; " + s[brace+1:]
        p.write_text(s)
        break
PY
fi

# Wire web tools & hermesc into standard Exact cache paths (fast symlinks)
mkdir -p "$HOME/.cache/exact" "$HOME/.cargo"
# Ensure Apple SDK stub swift-sdk.json + SDKSettings.json + SystemVersion.plist exist for crossSdk()/distributionToolchain()
mkdir -p "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices" \
         "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices"
[[ -f "$KIT_DIR/apple/ios/swift-sdk.json" ]] || \
  printf '{"targetTriples":{"arm64-apple-ios":{"sdkRootPath":"Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk","swiftResourcesPath":"swift"}}}\n' > "$KIT_DIR/apple/ios/swift-sdk.json"
[[ -f "$KIT_DIR/apple/macos/swift-sdk.json" ]] || \
  printf '{"targetTriples":{"arm64-apple-macosx":{"sdkRootPath":"Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk","swiftResourcesPath":"swift"}}}\n' > "$KIT_DIR/apple/macos/swift-sdk.json"
[[ -f "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/SDKSettings.json" ]] || \
  printf '{"Version":"27.1"}\n' > "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/SDKSettings.json"
[[ -f "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/SDKSettings.json" ]] || \
  printf '{"Version":"27.0"}\n' > "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/SDKSettings.json"
[[ -f "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices/SystemVersion.plist" ]] || \
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProductBuildVersion</key><string>24B75</string></dict></plist>\n' > "$KIT_DIR/apple/ios/Developer/Platforms/iPhoneOS.platform/Developer/SDKs/iPhoneOS27.1.sdk/System/Library/CoreServices/SystemVersion.plist"
[[ -f "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices/SystemVersion.plist" ]] || \
  printf '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>ProductBuildVersion</key><string>26A340</string></dict></plist>\n' > "$KIT_DIR/apple/macos/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX27.0.sdk/System/Library/CoreServices/SystemVersion.plist"
# exact-js-bake records its build-time CARGO_MANIFEST_DIR and CARGO_HOME/hermes-lean-sys; bind-mount/symlink both so tsc and hermesc resolve cleanly
if [[ ! -d /home/user/.local/share/exact-boat/sdk/node_modules ]]; then
  sudo mkdir -p /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
  sudo mount --bind "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || ln -sfn "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
fi
if [[ ! -e "$HOME/work/_temp/exact-sdk" ]]; then
  mkdir -p "$HOME/work/_temp"
  ln -sfn "$KIT_DIR/sdk" "$HOME/work/_temp/exact-sdk"
fi
if [[ -d "$KIT_DIR/hermes" && ! -d /home/user/.local/share/exact-boat/cargo/hermes-lean-sys ]]; then
  sudo mkdir -p /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
  sudo mount --bind "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || ln -sfn "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
fi
if [[ -d "$KIT_DIR/web-tools/tools" ]]; then
  ln -sfn "$KIT_DIR/web-tools/tools" "$HOME/.cache/exact/tools"
elif [[ -d "$KIT_DIR/web-tools/x86_64-unknown-linux-gnu" ]]; then
  ln -sfn "$KIT_DIR/web-tools" "$HOME/.cache/exact/tools"
fi
if [[ -d "$KIT_DIR/web-tools/binaryen" ]]; then
  ln -sfn "$KIT_DIR/web-tools/binaryen" "$HOME/.cache/exact/binaryen"
fi
if [[ -d "$KIT_DIR/hermes" ]]; then
  ln -sfn "$KIT_DIR/hermes" "$HOME/.cargo/hermes-lean-sys"
fi

EXACT_REF=$(cat "$KIT_DIR/EXACT_REF" 2>/dev/null || echo "")
# Expose prebuilt baker tools for Exact's OTA publisher (updates.mjs) so zero Rust is needed for OTA checks either
if [[ -n "$EXACT_REF" && -x "$KIT_DIR/tools/exact-bake" && -x "$KIT_DIR/tools/exact-js-bake" ]]; then
  mkdir -p "$HOME/.cache/exact/ota-tools/$EXACT_REF"
  ln -sfn "$KIT_DIR/tools/exact-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-bake"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-js-bake"
fi
HERMES_DIR=$(dirname "$(find "$KIT_DIR/hermes" -type f -name hermesc -print -quit 2>/dev/null || true)" 2>/dev/null || true)
# hermesc is inside <bundle>/bin/hermesc -> HERMES_LEAN_SYS_DIR is <bundle>
if [[ -n "$HERMES_DIR" && "$(basename "$HERMES_DIR")" == bin ]]; then
  HERMES_DIR=$(dirname "$HERMES_DIR")
fi

CARGO_DIR_EXPORT="$KIT_DIR/target"
GAME_CACHE_READY=0
if [[ -f "$KIT_DIR/.game-web-ready" && -d "$HOME/.cache/exact-native/cargo" ]]; then
  CARGO_DIR_EXPORT="$HOME/.cache/exact-native/cargo"
  GAME_CACHE_READY=1
fi

# Export for GitHub Actions and/or eval in shell
if [[ -n "${GITHUB_ENV:-}" ]]; then
  {
    echo "EXACT=$EXACT_EXPORT"
    echo "EXACT_REF=$EXACT_REF"
    echo "EXACT_R2_KIT=$KIT_DIR"
    echo "EXACT_BAKE_TOOL=$KIT_DIR/tools/exact-js-bake"
    echo "EXACT_GRAPH_TOOL=$KIT_DIR/tools/exact-bake"
    echo "EXACT_OTA_TOOLS_READY=1"
    echo "EXACT_REPACK_NO_RUST=1"
    if [[ -x "$KIT_DIR/tools/exact-filesystem" ]]; then echo "EXACT_FS_TOOL=$KIT_DIR/tools/exact-filesystem"; fi
    echo "EXACT_APPLE_ROOT=$KIT_DIR/apple"
    echo "CARGO_TARGET_DIR=$CARGO_DIR_EXPORT"
    if [[ "$GAME_CACHE_READY" == 1 ]]; then
      echo "CARGO_BUILD_BUILD_DIR=$CARGO_DIR_EXPORT"
      echo "EXACT_GAME_CACHE_READY=1"
    fi
    if [[ -n "$HERMES_DIR" ]]; then echo "HERMES_LEAN_SYS_DIR=$HERMES_DIR"; fi
  } >> "$GITHUB_ENV"
fi

if [[ -n "${GITHUB_PATH:-}" ]]; then
  {
    echo "$KIT_DIR/apple/bin"
    echo "$KIT_DIR/tools"
    if [[ "$GAME_CACHE_READY" == 1 && -d "$HOME/.cargo/bin" ]]; then echo "$HOME/.cargo/bin"; fi
  } >> "$GITHUB_PATH"
fi

cat > "$KIT_DIR/env.sh" <<EOF
export EXACT="$EXACT_EXPORT"
export EXACT_REF="$EXACT_REF"
export EXACT_R2_KIT="$KIT_DIR"
export EXACT_BAKE_TOOL="$KIT_DIR/tools/exact-js-bake"
export EXACT_GRAPH_TOOL="$KIT_DIR/tools/exact-bake"
export EXACT_OTA_TOOLS_READY=1
export EXACT_REPACK_NO_RUST=1
${KIT_DIR:+export EXACT_FS_TOOL="$KIT_DIR/tools/exact-filesystem"}
export EXACT_APPLE_ROOT="$KIT_DIR/apple"
export CARGO_TARGET_DIR="$CARGO_DIR_EXPORT"
${HERMES_DIR:+export HERMES_LEAN_SYS_DIR="$HERMES_DIR"}
export PATH="$KIT_DIR/apple/bin:$KIT_DIR/tools:$(if [[ "$GAME_CACHE_READY" == 1 ]]; then printf '%s:' "$HOME/.cargo/bin"; fi)\$PATH"
EOF
if [[ "$GAME_CACHE_READY" == 1 ]]; then
  printf 'export CARGO_BUILD_BUILD_DIR="%s"\nexport EXACT_GAME_CACHE_READY=1\n' "$CARGO_DIR_EXPORT" >> "$KIT_DIR/env.sh"
fi

echo "R2 kit ready at $KIT_DIR (EXACT_REF=${EXACT_REF:0:10})"
