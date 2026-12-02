#!/usr/bin/env bash
# Builds and restores the shared 6-hour macOS (xcode-27) Rust + SwiftPM + Hermes release cache on Cloudflare R2
# so store release builds (iOS .ipa & macOS .app/.zip) finish in ~1-2 minutes for any generated app.
# Usage: bash .github/ci/macos-release-cache.sh <publish|restore> <ios|macos>
set -euo pipefail

PHASE=${1:?Expected publish|restore}
PLATFORM=${2:?Expected ios|macos}
case "$PLATFORM" in ios|macos) ;; *) echo "Unknown Apple platform: $PLATFORM" >&2; exit 2 ;; esac
: "${EXACT_REF:?Expected EXACT_REF}"
[[ "$EXACT_REF" =~ ^[0-9a-f]{40}$ ]]

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
R2_PREFIX=${R2_PREFIX:-v2}

export EXACT="$HOME/work/_temp/exact-sdk"
export CARGO_TARGET_DIR="$HOME/.cache/exact-release/cargo"
mkdir -p "$CARGO_TARGET_DIR"

ensure_tool() {
  local bin=$1 pkg=${2:-$1}
  command -v "$bin" >/dev/null 2>&1 && return 0
  HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install "$pkg" >/dev/null
}

patch_cargo_profile() {
  python3 - "$EXACT/scripts/cargo-check.mjs" "$EXACT/host/apple/build.mjs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
s = p.read_text()
old = "export function wholeProgram(kind, profile) {\n"
inject = "  if (['apple','ios','macos','tvos'].includes(kind) && ['release','balanced'].includes(profile)) return ['--config', `profile.${profile}.lto=\"off\"`, '--config', `profile.${profile}.codegen-units=16`];\n"
if inject not in s and old in s:
    p.write_text(s.replace(old, old + inject, 1))
bp = Path(sys.argv[2])
bs = bp.read_text()
bold = "const swiftArgs = ['build', '-c', swiftWhole ? 'release' : 'debug', '--scratch-path', swiftBuildRoot, ...(swiftWhole ? [] : ['-Xswiftc', '-O', ...appleDeadStrip])"
bnew = "const swiftArgs = ['build', '-c', swiftWhole ? 'release' : 'debug', '--scratch-path', swiftBuildRoot, ...(swiftWhole ? ['-Xswiftc', '-num-threads', '-Xswiftc', '4'] : ['-Xswiftc', '-O', ...appleDeadStrip])"
if bold in bs:
    bp.write_text(bs.replace(bold, bnew, 1))
PY
}

setup_sdk_and_rust() {
  bash "$ci_dir/checkout.sh" "$EXACT_REF" "$EXACT"
  (cd "$EXACT" && bun install --frozen-lockfile && git ls-tree -rtz --name-only HEAD | xargs -0 touch -ch -t 202001010000)
  patch_cargo_profile
  touch -t 202001010000 "$EXACT/scripts/cargo-check.mjs" "$EXACT/host/apple/build.mjs"
  if [[ -f "$CARGO_TARGET_DIR/GeneratedBatch.swift" && -f "$EXACT/kernel/build/apple-batch.mjs" ]]; then
    bun "$EXACT/kernel/build/apple-batch.mjs"
    local gen="$EXACT/host/apple/Sources/ExactCore/GeneratedBatch.swift"
    if cmp -s "$gen" "$CARGO_TARGET_DIR/GeneratedBatch.swift"; then
      touch -r "$CARGO_TARGET_DIR/GeneratedBatch.swift" "$gen"
    fi
  fi
  command -v rustup >/dev/null 2>&1 || {
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
    export PATH="$HOME/.cargo/bin:$PATH"
    [[ -n "${GITHUB_PATH:-}" ]] && echo "$HOME/.cargo/bin" >> "$GITHUB_PATH"
  }
  local pin target host
  pin=$(EXACT="$EXACT" bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
  target=$([[ "$PLATFORM" == ios ]] && echo aarch64-apple-ios || echo aarch64-apple-darwin)
  rustup toolchain install "$pin" --profile minimal --target "$target"
  host=$(rustc +"$pin" -vV | awk '/^host:/ {print $2}')
  cargo +"$pin" run --locked --manifest-path "$EXACT/vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml" -- --target "$host" --target "$target"
  if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'EXACT=%s\nCARGO_TARGET_DIR=%s\n' "$EXACT" "$CARGO_TARGET_DIR" >> "$GITHUB_ENV"
  fi
}

r2_upload() {
  local src=$1 dst=$2
  RCLONE_CONFIG_R2_TYPE=s3 \
  RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" \
  RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone copyto --s3-disable-checksum --s3-upload-cutoff 200M --s3-chunk-size 100M "$src" "r2:${R2_BUCKET}/${R2_PREFIX}/${dst}"
}

case "$PHASE" in
  restore)
    ensure_tool zstd
    slot="macos-cache-${PLATFORM}"
    ptr=$(curl -fsSL --max-time 8 "${R2_BASE}/current/${slot}.json" 2>/dev/null || true)
    prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
    remote_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
    if [[ -n "$prefix" ]]; then
      cache_url="${R2_BASE}/${prefix}/${slot}.tar.zst"
      [[ -n "$remote_ref" && "$remote_ref" != "legacy" ]] || remote_ref=$(curl -fsSL --max-time 8 "${R2_BASE}/${prefix}/${slot}.ref" 2>/dev/null | tr -d '[:space:]' || true)
    else
      cache_url="${R2_BASE}/${slot}.tar.zst"
      remote_ref=$(curl -fsSL --max-time 8 "${R2_BASE}/${slot}.ref" 2>/dev/null | tr -d '[:space:]' || true)
    fi
    if [[ "$remote_ref" == "$EXACT_REF" ]]; then
      echo "Restoring warm macOS ${PLATFORM} release cache from R2 (ref ${EXACT_REF:0:10})..."
      t0=$(date +%s)
      curl -fsSL --retry 3 --connect-timeout 10 "$cache_url" | zstd -dc | tar -xf - -C "$HOME"
      echo "Restored macOS ${PLATFORM} R2 cache in $(( $(date +%s) - t0 ))s"
    else
      echo "::notice::No matching R2 macOS ${PLATFORM} cache for ${EXACT_REF:0:10} (found: ${remote_ref:-none}); building cold."
    fi
    is_game=false
    if [[ "${EXACT_GAME_CACHE:-0}" == 1 ]] || bash "$ci_dir/game-cache.sh" is-game "${GITHUB_WORKSPACE:-.}/apps/apps/app.json"; then
      is_game=true
      CARGO_TARGET_DIR="$CARGO_TARGET_DIR" CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR" \
        bash "$ci_dir/game-cache.sh" restore "$PLATFORM" "macos-game-cache-${PLATFORM}"
    fi
    setup_sdk_and_rust
    if [[ "$is_game" == true ]]; then
      pin=$(EXACT="$EXACT" bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
      rustup component add --toolchain "$pin" rustfmt clippy >/dev/null 2>&1 || true
      rustup target add --toolchain "$pin" wasm32-unknown-unknown >/dev/null 2>&1 || true
      if [[ -n "${GITHUB_ENV:-}" ]]; then
        printf 'CARGO_BUILD_BUILD_DIR=%s\nEXACT_GAME_APP=1\n' "$CARGO_TARGET_DIR" >> "$GITHUB_ENV"
      fi
    fi ;;

  publish)
    : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
    ensure_tool zstd
    ensure_tool rclone
    setup_sdk_and_rust

    work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/macos-cache-pub.XXXXXX")
    trap 'rm -rf "$work"' EXIT

    # Seed the starter fixture under a neutral identity with store="0" (matching default Store release builds)
    app="$work/seed-app"
    mkdir -p "$app"
    git -C "$GITHUB_WORKSPACE" archive HEAD:apps/apps | tar -x -C "$app"
    (
      cd "$app"
      jq '.id="dev.disposabl.exactcacheseed" | .app.id=.id | .app.name="ExactCacheSeed" | .name=.app.name | .short_name=.name | .deploy.store.ios="0" | .deploy.store.macos="0"' app.json > manifest.tmp
      mv manifest.tmp app.json
      [[ -f auth.ts ]] && sed -i '' 's|dev\.disposabl\.exact:/oauth/google|dev.disposabl.exactcacheseed:/oauth/google|g' auth.ts
      mkdir -p .exact
      ln -sfn "$EXACT" .exact/checkout
      bun install --frozen-lockfile --silent
    )

    export CONVEX_ORIGIN=wss://cache-check.invalid CONVEX_SITE_ORIGIN=https://cache-check.invalid
    export EXACT_UPDATE_TRUST=production EXACT_NON_EXEMPT_ENCRYPTION=false EXACT_VERSION=0.1.0 EXACT_BUILD_NUMBER=1
    cd "$app"
    if [[ "$PLATFORM" == ios ]]; then
      bun exact.mjs ios --device --release --unsigned --archive "$work/seed.ipa" --json > "$work/build.json"
    else
      EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$work/build.json"
    fi

    gen="$EXACT/host/apple/Sources/ExactCore/GeneratedBatch.swift"
    [[ -f "$gen" ]] && cp -p "$gen" "$CARGO_TARGET_DIR/GeneratedBatch.swift"

    paths=()
    for p in .cargo/registry/cache .cargo/registry/index .cargo/registry/src .cargo/git/db .cargo/hermes-lean-sys .cache/exact-release/cargo; do
      [[ -e "$HOME/$p" ]] && paths+=("$p")
    done

    archive="$work/macos-cache-${PLATFORM}.tar.zst"
    tar -C "$HOME" -cf - \
      --exclude=incremental --exclude=.cargo-lock --exclude='*.lck' --exclude='*.part' \
      --exclude='*.sdk' --exclude='ModuleCache*' --exclude='*-module-cache' --exclude='*.dSYM' \
      --exclude='*/release/ExactIOS' --exclude='*/release/ExactMac' --exclude='*.linked' \
      --exclude='*.ipa' --exclude='*.app' --exclude='*.receipt.json' --exclude='*.build.json' \
      --exclude='*exactcacheseed*' --exclude='*exact-cache-seed*' --exclude='bake-*' \
      "${paths[@]}" | zstd -T0 -3 -o "$archive"

    slot="macos-cache-${PLATFORM}"
    ver="$(date -u +%Y%m%d%H%M%S)-${EXACT_REF:0:10}"
    ver_prefix="versions/${slot}/${ver}"
    echo "Uploading macOS ${PLATFORM} release cache ($(du -h "$archive" | cut -f1)) to R2 (${ver_prefix})..."
    r2_upload "$archive" "${ver_prefix}/${slot}.tar.zst"
    printf '%s\n' "$EXACT_REF" > "$work/ref.txt"
    r2_upload "$work/ref.txt" "${ver_prefix}/${slot}.ref"
    jq -n --arg slot "$slot" --arg ver "$ver" --arg ref "$EXACT_REF" --arg prefix "$ver_prefix" \
      '{slot: $slot, version: $ver, ref: $ref, prefix: $prefix}' > "$work/current.json"
    r2_upload "$work/current.json" "current/${slot}.json"
    bash "$ci_dir/r2-prune.sh" slot "$slot" "${R2_KEEP_VERSIONS:-2}"
    echo "Published macOS ${PLATFORM} R2 release cache for ${EXACT_REF:0:10}"
    if [[ "${EXACT_SKIP_GAME_CACHE:-0}" != 1 ]]; then
      CARGO_TARGET_DIR="$CARGO_TARGET_DIR" CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR" \
        bash "$ci_dir/game-cache.sh" publish "$PLATFORM" "macos-game-cache-${PLATFORM}"
    fi ;;

  *)
    echo "Unknown phase: $PHASE" >&2; exit 2 ;;
esac
