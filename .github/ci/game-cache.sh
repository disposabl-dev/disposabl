#!/usr/bin/env bash
# Builds, publishes, and restores pre-warmed Exact game engine caches (all exact/game* crates)
# on Cloudflare R2 so game apps (`"game"` in app.json) and Boat sandboxes skip cold-compiling
# exact-game, exact-game-derive, exact-game-render, exact-game-physics (Rapier), exact-game-audio,
# exact-game-bake, exact-game-app, exact-game-apple, exact-gpu, and exact-gpu-reflect.
#
# Usage:
#   bash .github/ci/game-cache.sh seed <dir>
#   bash .github/ci/game-cache.sh warm <web|android|ios|macos|linux|windows>
#   bash .github/ci/game-cache.sh publish <web|android|ios|macos|linux|windows> [slot]
#   bash .github/ci/game-cache.sh restore <web|android|ios|macos|linux|windows> [slot]
#   bash .github/ci/game-cache.sh is-game [path/to/app.json]
set -euo pipefail

CMD=${1:?Expected seed|warm|publish|restore|is-game}
shift || true

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
R2_BASE=${EXACT_R2_BASE_URL:-https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2}
R2_PREFIX=${R2_PREFIX:-v2}
R2_KEEP_VERSIONS=${R2_KEEP_VERSIONS:-2}

default_slot() {
  local platform=$1
  echo "game-${platform}"
}

validate_platform() {
  case "$1" in
    web|android|ios|macos|linux|windows) ;;
    *) echo "Unknown game cache platform: $1" >&2; exit 2 ;;
  esac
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

ensure_game_toolchains() {
  local platform=$1
  : "${EXACT:?Expected EXACT}"
  local pin web_tc bindgen bg_bin bg_tmp bg_url bin_dir cargo_home
  cargo_home="${CARGO_HOME:-$HOME/.cargo}"
  export PATH="$cargo_home/bin:$PATH"
  for bin_dir in "$HOME/.cache/exact/binaryen"/*/bin; do
    if [[ -d "$bin_dir" ]]; then export PATH="$bin_dir:$PATH"; fi
  done
  pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')
  rustup toolchain install "$pin" --profile minimal --component rustfmt --component clippy >/dev/null 2>&1 || \
    rustup component add --toolchain "$pin" rustfmt clippy >/dev/null 2>&1 || true

  case "$platform" in
    web)
      web_tc=$(bun -e 'const { WEB_TOOLCHAIN } = await import(process.env.EXACT + "/scripts/cargo-check.mjs"); console.log(WEB_TOOLCHAIN);')
      bindgen=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/game/Cargo.toml").text()).workspace.dependencies["wasm-bindgen"].replace(/^=/, ""))')
      rustup target add --toolchain "$pin" wasm32-unknown-unknown >/dev/null 2>&1 || true
      rustup toolchain install "$web_tc" --profile minimal --component rust-src --component llvm-tools --component clippy --target wasm32-unknown-unknown
      if [[ "$(wasm-bindgen --version 2>/dev/null || true)" != "wasm-bindgen $bindgen" ]]; then
        bg_bin="$cargo_home/bin"
        mkdir -p "$bg_bin" "${RUNNER_TEMP:-/tmp}"
        bg_tmp=$(mktemp -d "${RUNNER_TEMP:-/tmp}/wasm-bindgen.XXXXXXXX")
        bg_url="https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${bindgen}/wasm-bindgen-${bindgen}-x86_64-unknown-linux-musl.tar.gz"
        if [[ "$(uname -s):$(uname -m)" == "Linux:x86_64" ]] && curl -fsSL --retry 3 --connect-timeout 10 "$bg_url" | tar -xz -C "$bg_tmp" --strip-components=1 && [[ -x "$bg_tmp/wasm-bindgen" ]]; then
          mv "$bg_tmp/wasm-bindgen" "$bg_bin/wasm-bindgen"
          chmod +x "$bg_bin/wasm-bindgen"
          rm -rf "$bg_tmp"
        else
          rm -rf "$bg_tmp"
          cargo +"$pin" install wasm-bindgen-cli --version "$bindgen" --locked --force
        fi
      fi
      ;;
    android)
      rustup target add --toolchain "$pin" aarch64-linux-android >/dev/null 2>&1 || true ;;
    ios)
      rustup target add --toolchain "$pin" aarch64-apple-ios >/dev/null 2>&1 || true ;;
    macos)
      rustup target add --toolchain "$pin" aarch64-apple-darwin >/dev/null 2>&1 || true ;;
    linux)
      rustup target add --toolchain "$pin" x86_64-unknown-linux-gnu >/dev/null 2>&1 || true ;;
    windows)
      rustup target add --toolchain "$pin" x86_64-pc-windows-msvc >/dev/null 2>&1 || true ;;
  esac

  if ! cargo +"$pin" fetch --locked --offline --manifest-path "$EXACT/Cargo.toml" >/dev/null 2>&1; then
    cargo +"$pin" fetch --locked --manifest-path "$EXACT/Cargo.toml"
  fi
  bun --no-env-file -e '
    const { sdkFetch } = await import(process.env.EXACT + "/game/app/shells.mjs");
    if (!sdkFetch({ offline: true }).ok) {
      const res = sdkFetch();
      if (!res.ok) { console.error(res.message); process.exit(1); }
    }
  '
}

# Scaffold a fixture game that links EVERY exact/game* crate:
# exact-game, exact-game-derive, exact-game-render, exact-game-physics (Rapier),
# exact-game-audio, exact-game-bake (art/), exact-game-app, exact-game-apple,
# exact-gpu, and exact-gpu-reflect.
create_game_seed() {
  local dest=$1
  : "${EXACT:?Expected EXACT}"
  rm -rf "$dest"
  mkdir -p "$(dirname "$dest")"
  local seed_dir="$dest/exact-game-seed"
  bun --no-env-file "$EXACT/game/new.mjs" "$seed_dir" --assets --render >/dev/null

  # Add logic/Cargo.toml with exact-game-physics (Rapier) + exact-game-bake so ALL exact/game* crates compile.
  cat > "$seed_dir/logic/Cargo.toml" <<'TOML'
[package]
name = "exact-game-seed-logic"
version = "0.1.0"
edition = "2021"
license = "MIT"
workspace = "../.shells"

[dependencies]
exact-game.workspace = true
exact-game-physics.workspace = true

[dev-dependencies]
exact-game-bake.workspace = true
TOML

  # Reference exact_game_physics in logic/src/lib.rs so rustc compiles and links Rapier cleanly.
  python3 - "$seed_dir/logic/src/lib.rs" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
src = p.read_text()
marker = "use exact_game_physics as _;\n"
if marker not in src:
    p.write_text(marker + src)
PY

  # Enable game.audio = true (compiles exact-game-audio) alongside game.assets = true and game.render,
  # add app icons + binary-only store levels (matching Exact's game store="0" requirement).
  mkdir -p "$seed_dir/assets"
  if [[ -f "$EXACT/apps/spark/assets/icon.png" ]]; then
    cp "$EXACT/apps/spark/assets/icon.png" "$seed_dir/assets/icon.png"
  fi
  jq '
    .name = "ExactGameSeed"
    | .short_name = "ExactGameSeed"
    | .id = "dev.disposabl.exactgameseed"
    | .app = { id: "dev.disposabl.exactgameseed", name: "ExactGameSeed" }
    | .game.audio = true
    | .game.assets = true
    | .icons = [{ src: "assets/icon.png", type: "image/png", sizes: "1024x1024" }]
    | .deploy = { store: { web: "0", android: "0", ios: "0", macos: "0", linux: "0", windows: "0" } }
  ' "$seed_dir/app.json" > "$seed_dir/app.json.tmp" && mv "$seed_dir/app.json.tmp" "$seed_dir/app.json"

  # Regenerate .shells/ after adding logic/Cargo.toml and game.audio = true.
  bun --no-env-file "$EXACT/game/app/shells.mjs" "$seed_dir" >/dev/null
  printf '%s\n' "$seed_dir"
}

warm_game_platform() (
  local platform=$1
  validate_platform "$platform"
  : "${EXACT:?Expected EXACT}"
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
  export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
  mkdir -p "$CARGO_TARGET_DIR" "$CARGO_BUILD_BUILD_DIR"

  ensure_game_toolchains "$platform"

  local work seed_dir pin web_tc
  mkdir -p "${RUNNER_TEMP:-/tmp}"
  work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/exact-game-seed.XXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  seed_dir=$(create_game_seed "$work")
  pin=$(bun -e 'console.log(Bun.TOML.parse(await Bun.file(process.env.EXACT + "/rust-toolchain.toml").text()).toolchain.channel)')

  echo "game-cache: warming all exact/game* crates for ${platform} (CARGO_TARGET_DIR=${CARGO_TARGET_DIR}, CARGO_BUILD_BUILD_DIR=${CARGO_BUILD_BUILD_DIR})..."
  local t0
  t0=$(date +%s)

  (
    cd "$seed_dir"
    unset EXACT_REPACK_NO_RUST
    export EXACT_UPDATE_TRUST=production EXACT_GAME_APP=1 EXACT_VERSION=0.1.0 EXACT_BUILD_NUMBER=1
    export CONVEX_ORIGIN=wss://cache-check.invalid CONVEX_SITE_ORIGIN=https://cache-check.invalid
    export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
    for bin_dir in "$HOME/.cache/exact/binaryen"/*/bin; do
      [[ -d "$bin_dir" ]] && export PATH="$bin_dir:$PATH"
    done

    case "$platform" in
      web)
        # 1. Host tests + determinism lints (warms exact-game, exact-game-derive, exact-game-physics, exact-game-bake on host)
        bun --no-env-file exact.mjs test-rust
        # 2. Shipping web wasm build (warms web profile + -Zbuild-std + exact-game-render + exact-game-audio + exact-web)
        EXACT_WEB_DIST="$work/dist-web" bun --no-env-file exact.mjs web-build
        test -s "$work/dist-web/index.html"
        # 3. Dev-loop gpu-dev wasm profile (warms `bun exact.mjs web` for Boat agents with exact SDK flags)
        EXACT_GAME_PROOF_PROFILE=gpu-dev EXACT_WEB_DIST="$work/dist-web-dev" bun --no-env-file exact.mjs web-build
        test -s "$work/dist-web-dev/index.html"
        ;;
      android)
        keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$work/ephemeral.p12" \
          -storepass android -keypass android -alias android -keyalg RSA -keysize 2048 -dname "CN=ExactGameSeed" -validity 2 >/dev/null 2>&1
        EXACT_KEYSTORE="$work/ephemeral.p12" EXACT_KEYSTORE_PASSWORD=android EXACT_KEY_ALIAS=android EXACT_KEY_PASSWORD=android \
          bun --no-env-file exact.mjs android --release --no-install --json > "$work/android.json"
        test -s "$(jq -er '.path' "$work/android.json")"
        ;;
      ios)
        bun --no-env-file exact.mjs ios --device --release --unsigned --archive "$work/seed.ipa" --json > "$work/ios.json"
        unzip -tq "$work/seed.ipa" >/dev/null
        ;;
      macos)
        EXACT_IDENTITY=- bun --no-env-file exact.mjs mac --release --json > "$work/mac.json"
        test -d "$(jq -er '.path' "$work/mac.json")"
        ;;
      linux)
        bun --no-env-file "$SCRIPT_DIR/build-linux-release.mjs" --out "$work/dist-linux" --json > "$work/linux.json"
        test -s "$(jq -er '.path' "$work/linux.json")"
        ;;
      windows)
        if [[ -z "${VCToolsRedistDir:-}" && -f "$SCRIPT_DIR/windows-linux.sh" ]]; then
          source "$SCRIPT_DIR/windows-linux.sh"
          windows_linux env
        fi
        bun --no-env-file "$SCRIPT_DIR/build-windows-release.mjs" --out "$work/dist-windows" --json > "$work/windows.json"
        test -s "$(jq -er '.path' "$work/windows.json")"
        ;;
    esac
  )

  # Remove seed-specific artifacts so only shared exact/game* & registry artifacts remain in the target dir.
  find "$CARGO_TARGET_DIR" -maxdepth 5 \( -name '*exactgameseed*' -o -name '*exact_game_seed*' -o -name '*exact-game-seed*' \) -exec rm -rf {} + 2>/dev/null || true
  echo "game-cache: warmed ${platform} in $(( $(date +%s) - t0 ))s"
)

publish_game_cache() {
  local platform=$1 slot=${2:-$(default_slot "$1")}
  validate_platform "$platform"
  : "${EXACT:?Expected EXACT}" "${EXACT_REF:?Expected EXACT_REF}"
  : "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"

  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/exact-native/cargo}"
  export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"

  warm_game_platform "$platform"

  local work archive rel_target paths=() p
  mkdir -p "${RUNNER_TEMP:-/tmp}"
  work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/game-cache-pub.XXXXXX")
  trap 'rm -rf "$work"' RETURN

  rel_target="${CARGO_TARGET_DIR#"$HOME/"}"
  for p in .cargo/registry/cache .cargo/registry/index .cargo/registry/src .cargo/git/db "$rel_target"; do
    if [[ -e "$HOME/$p" ]]; then paths+=("$p"); fi
  done
  if [[ "$platform" == web && -x "$HOME/.cargo/bin/wasm-bindgen" ]]; then
    paths+=(".cargo/bin/wasm-bindgen")
  fi
  if [[ "$platform" == android ]]; then
    for p in .gradle/caches/modules-2 .gradle/caches/build-cache-1 .gradle/wrapper/dists; do
      if [[ -e "$HOME/$p" ]]; then paths+=("$p"); fi
    done
  fi
  if (( ${#paths[@]} == 0 )); then
    echo "game-cache: no cache paths found to archive for ${platform}" >&2
    exit 1
  fi

  archive="$work/${slot}.tar.zst"
  tar --format pax -C "$HOME" -cf - \
    --exclude=incremental --exclude='.gradle/*.lock' --exclude=.cargo-lock --exclude='*.lck' --exclude='*.part' \
    --exclude='*.sdk' --exclude='ModuleCache*' --exclude='*-module-cache' --exclude='*.dSYM' --exclude='.cache/exact-windows/wineprefix' \
    --exclude='*/release/ExactIOS' --exclude='*/release/ExactMac' --exclude='*/release/apps-linux' --exclude='*/release/apps-windows*' --exclude='*.linked' \
    --exclude='*.ipa' --exclude='*.apk' --exclude='*.aab' --exclude='*.app' --exclude='*.tar.gz' --exclude='*.zip' \
    --exclude='*.receipt.json' --exclude='*.build.json' --exclude='*exactcacheseed*' --exclude='*exact-cache-seed*' \
    --exclude='*exactgameseed*' --exclude='*exact_game_seed*' --exclude='*exact-game-seed*' --exclude='bake-*' \
    "${paths[@]}" | zstd -T0 -3 -o "$archive"

  local ver ver_prefix ptr
  ver="$(date -u +%Y%m%d%H%M%S)-${EXACT_REF:0:10}"
  ver_prefix="versions/${slot}/${ver}"
  echo "game-cache: uploading ${slot} ($(du -h "$archive" | cut -f1)) to R2 (${ver_prefix})..."
  r2_upload "$archive" "${ver_prefix}/${slot}.tar.zst"
  printf '%s\n' "$EXACT_REF" > "$work/${slot}.ref"
  r2_upload "$work/${slot}.ref" "${ver_prefix}/${slot}.ref"

  ptr="$work/current-${slot}.json"
  jq -n --arg slot "$slot" --arg ver "$ver" --arg ref "$EXACT_REF" --arg prefix "$ver_prefix" \
    '{slot: $slot, version: $ver, ref: $ref, prefix: $prefix}' > "$ptr"
  r2_upload "$ptr" "current/${slot}.json"
  bash "$SCRIPT_DIR/r2-prune.sh" slot "$slot" "$R2_KEEP_VERSIONS"
  echo "game-cache: published ${slot} for ${EXACT_REF:0:10}"
}

restore_game_cache() {
  local platform=$1 slot=${2:-$(default_slot "$1")}
  validate_platform "$platform"
  local dest_home="${GAME_CACHE_DEST_HOME:-$HOME}"
  local target_dir="${CARGO_TARGET_DIR:-$dest_home/.cache/exact-native/cargo}"

  command -v zstd >/dev/null 2>&1 || {
    if command -v apt-get >/dev/null 2>&1; then
      sudo -n apt-get -qq update >/dev/null 2>&1 || true
      sudo -n DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends zstd >/dev/null 2>&1 || true
    elif command -v brew >/dev/null 2>&1; then
      HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install zstd >/dev/null
    fi
  }

  local ptr prefix remote_ref cache_url t0
  ptr=$(curl -fsSL --max-time 8 "${R2_BASE}/current/${slot}.json" 2>/dev/null || true)
  prefix=$(jq -r '.prefix // empty' <<< "$ptr" 2>/dev/null || true)
  remote_ref=$(jq -r '.ref // empty' <<< "$ptr" 2>/dev/null || true)
  if [[ -z "$prefix" ]]; then
    echo "::notice::No R2 ${slot} game cache published yet; building game crates cold."
    return 0
  fi
  if [[ -n "${EXACT_REF:-}" && -n "$remote_ref" && "$remote_ref" != "$EXACT_REF" ]]; then
    echo "::notice::R2 ${slot} game cache ref (${remote_ref:0:10}) does not match EXACT_REF (${EXACT_REF:0:10}); building game crates cold."
    return 0
  fi

  cache_url="${R2_BASE}/${prefix}/${slot}.tar.zst"
  mkdir -p "$dest_home"
  echo "Restoring warm R2 ${slot} game cache (ref ${remote_ref:0:10})..."
  t0=$(date +%s)
  if ! curl -fsSL --retry 3 --connect-timeout 10 "$cache_url" | zstd -dc | tar -xf - -C "$dest_home"; then
    echo "::notice::Failed to restore R2 ${slot} game cache; continuing with cold build."
    return 0
  fi
  echo "Restored R2 ${slot} game cache in $(( $(date +%s) - t0 ))s"

  if [[ -n "${GITHUB_ENV:-}" ]]; then
    {
      echo "CARGO_TARGET_DIR=$target_dir"
      echo "CARGO_BUILD_BUILD_DIR=$target_dir"
      echo "EXACT_GAME_CACHE_READY=1"
    } >> "$GITHUB_ENV"
  fi
  if [[ -n "${GITHUB_PATH:-}" && -d "$dest_home/.cargo/bin" ]]; then
    echo "$dest_home/.cargo/bin" >> "$GITHUB_PATH"
  fi
}

case "$CMD" in
  is-game)
    manifest=${1:-apps/apps/app.json}
    [[ -f "$manifest" ]] && jq -e '.game != null' "$manifest" >/dev/null 2>&1
    ;;
  seed)
    dest=${1:?Expected destination directory}
    create_game_seed "$dest"
    ;;
  warm)
    platform=${1:?Expected platform}
    warm_game_platform "$platform"
    ;;
  publish)
    platform=${1:?Expected platform}
    slot=${2:-}
    publish_game_cache "$platform" "$slot"
    ;;
  restore)
    platform=${1:?Expected platform}
    slot=${2:-}
    restore_game_cache "$platform" "$slot"
    ;;
  *)
    echo "Usage: game-cache.sh <seed|warm|publish|restore|is-game> ..." >&2
    exit 2
    ;;
esac
