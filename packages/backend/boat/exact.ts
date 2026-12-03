export const bakedKitDir = "$HOME/.local/share/disposabl-exact-kit";
export const defaultR2BaseUrl = "https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2";
export const bootstrapR2Kit = (r2BaseUrl: string, prefix = "") => `set -euo pipefail
CACHE_DIR="$HOME/.cache/exact-r2-kit"
KIT_DIR="$CACHE_DIR"
BAKED_KIT="${bakedKitDir}"
R2_BASE='${r2BaseUrl}'
COMMON_PREFIX='${prefix}'
if [[ -s /opt/disposabl-devices/exact-kit.sqsh ]]; then
  "$HOME/.local/bin/disposabl-device" toolchain exact
  "$HOME/.local/bin/disposabl-device" toolchain ndk
fi
if [ -n "$COMMON_PREFIX" ] || {
  [ "$R2_BASE" = '${defaultR2BaseUrl}' ] &&
    [ -f "$BAKED_KIT/.common-ready" ] && [ -f "$BAKED_KIT/.web-tools-ready" ];
}; then
  KIT_DIR="$BAKED_KIT"
fi
LEGACY_KIT="$HOME/.local/share/exact-r2-kit"
mkdir -p "$KIT_DIR" "$CACHE_DIR" "$LEGACY_KIT" "$HOME/.cache/exact" "$HOME/.cargo" "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
touch "$HOME/.boatignore"
for pattern in \\
  '/disposabl-workspaces/**/node_modules/' \\
  '/disposabl-workspaces/**/.next/cache/' \\
  '/disposabl-workspaces/**/.gradle/' \\
  '/disposabl-workspaces/**/apps/apps/target/' \\
  '/disposabl-workspaces/**/apps/apps/dist/' \\
  '/.cargo/registry/' '/.cargo/git/' '/.gradle/caches/' '/.npm/_cacache/'; do
  grep -Fqx "$pattern" "$HOME/.boatignore" || printf '\\n%s\\n' "$pattern" >> "$HOME/.boatignore"
done
if [ ! -f "$KIT_DIR/.common-ready" ] || [ ! -f "$KIT_DIR/.web-tools-ready" ]; then
  if ! command -v zstd >/dev/null 2>&1; then
    sudo -n apt-get -qq update >/dev/null 2>&1 || true
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends zstd >/dev/null 2>&1 || true
  fi
  pid_common=""
  pid_web=""
  if [ -z "$COMMON_PREFIX" ]; then
    COMMON_PTR="$(curl -fsSL --max-time 5 "$R2_BASE/current/common.json" 2>/dev/null || true)"
    COMMON_PREFIX="$(printf '%s' "$COMMON_PTR" | bun -e 'try { const p = JSON.parse(await Bun.stdin.text()).prefix; if (typeof p === "string") process.stdout.write(p.replace(/^\\/+|\\/+$/g, "")); } catch {}' 2>/dev/null || true)"
  fi
  COMMON_BASE="$R2_BASE"
  if [ -n "$COMMON_PREFIX" ]; then COMMON_BASE="$R2_BASE/$COMMON_PREFIX"; fi
  if [ ! -f "$KIT_DIR/.common-ready" ]; then
    (
      if curl -fsSL --retry 3 --connect-timeout 10 "$COMMON_BASE/repack-kit-common.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR"; then
        touch "$KIT_DIR/.common-ready"
      fi
    ) &
    pid_common=$!
  fi
  if [ ! -f "$KIT_DIR/.web-tools-ready" ]; then
    (
      mkdir -p "$KIT_DIR/web-tools"
      if curl -fsSL --retry 2 --connect-timeout 8 "$COMMON_BASE/web-tools.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/web-tools" 2>/dev/null; then
        touch "$KIT_DIR/.web-tools-ready"
      fi
    ) &
    pid_web=$!
  fi
  [ -z "$pid_common" ] || wait "$pid_common" || true
  [ -z "$pid_web" ] || wait "$pid_web" || true
fi
[ -f "$KIT_DIR/.common-ready" ] || exit 0
# Move any legacy snapshot-persisted R2 kit out of ~/.local/share into excluded ~/.cache storage.
legacy_backup=""
for old in "$LEGACY_KIT"/{sdk,tools,hermes,apple,web-tools,target,EXACT_REF,.common-ready,.web-tools-ready,.game-web-ready,game-web-*}; do
  if [[ -e "$old" || -L "$old" ]]; then
    [ -n "$legacy_backup" ] || legacy_backup="$(mktemp -d "$HOME/.cache/exact-r2-legacy.XXXXXX")"
    mv -- "$old" "$legacy_backup/"
  fi
done
mkdir -p "$HOME/work/_temp"
ln -sfn "$KIT_DIR/sdk" "$HOME/work/_temp/exact-sdk"
if [ ! -d /home/user/.local/share/exact-boat/sdk/node_modules ]; then
  mkdir -p /home/user/.local/share/exact-boat 2>/dev/null || true
  ln -sfn "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
fi
if [ -d "$KIT_DIR/hermes" ] && [ ! -d /home/user/.local/share/exact-boat/cargo/hermes-lean-sys ]; then
  mkdir -p /home/user/.local/share/exact-boat/cargo 2>/dev/null || true
  ln -sfn "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
fi
if [ -d "$KIT_DIR/web-tools/tools" ]; then
  ln -sfn "$KIT_DIR/web-tools/tools" "$HOME/.cache/exact/tools"
elif [ -d "$KIT_DIR/web-tools/x86_64-unknown-linux-gnu" ]; then
  ln -sfn "$KIT_DIR/web-tools" "$HOME/.cache/exact/tools"
fi
if [ -d "$KIT_DIR/web-tools/binaryen" ]; then
  ln -sfn "$KIT_DIR/web-tools/binaryen" "$HOME/.cache/exact/binaryen"
fi
if [ -d "$KIT_DIR/hermes" ]; then
  ln -sfn "$KIT_DIR/hermes" "$HOME/.cargo/hermes-lean-sys"
fi
EXACT_REF="$(cat "$KIT_DIR/EXACT_REF" 2>/dev/null || true)"
if [ -n "$EXACT_REF" ] && [ -x "$KIT_DIR/tools/exact-bake" ] && [ -x "$KIT_DIR/tools/exact-js-bake" ]; then
  mkdir -p "$HOME/.cache/exact/ota-tools/$EXACT_REF"
  ln -sfn "$KIT_DIR/tools/exact-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-bake"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-js-bake"
fi
HERMES_BIN="$(find "$KIT_DIR/hermes" -type f -name hermesc -print -quit 2>/dev/null || true)"
HERMES_DIR=""
if [ -n "$HERMES_BIN" ]; then
  HERMES_DIR="$(dirname "$HERMES_BIN")"
  if [ "$(basename "$HERMES_DIR")" = "bin" ]; then HERMES_DIR="$(dirname "$HERMES_DIR")"; fi
fi
cat > "$LEGACY_KIT/env.sh" <<EOF
export EXACT="$KIT_DIR/sdk"
export EXACT_REF="$EXACT_REF"
export EXACT_R2_KIT="$KIT_DIR"
export EXACT_R2_BASE_URL="$R2_BASE"
export EXACT_BAKE_TOOL="$KIT_DIR/tools/exact-js-bake"
export EXACT_GRAPH_TOOL="$KIT_DIR/tools/exact-bake"
export EXACT_OTA_TOOLS_READY=1
export EXACT_REPACK_NO_RUST=1
unset EXACT_GAME_CACHE_READY
[ ! -x "$KIT_DIR/tools/exact-filesystem" ] || export EXACT_FS_TOOL="$KIT_DIR/tools/exact-filesystem"
export EXACT_APPLE_ROOT="$KIT_DIR/apple"
export CARGO_TARGET_DIR="$CACHE_DIR/target"
export CARGO_BUILD_BUILD_DIR="$CACHE_DIR/target"
[ -z "$HERMES_DIR" ] || export HERMES_LEAN_SYS_DIR="$HERMES_DIR"
export PATH="$KIT_DIR/apple/bin:$KIT_DIR/tools:\\$HOME/.cargo/bin:\\$HOME/.local/bin:\\$PATH"
if [ -x /opt/disposabl-devices/android/sdk/platform-tools/adb ]; then
  export ANDROID_HOME="\\\${ANDROID_HOME:-/opt/disposabl-devices/android/sdk}"
  export ANDROID_SDK_ROOT="\\\${ANDROID_SDK_ROOT:-\\$ANDROID_HOME}"
  export JAVA_HOME="\\\${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk-amd64}"
  export PATH="\\$ANDROID_HOME/platform-tools:\\$PATH"
fi
EOF
hook='[ ! -r "$HOME/.local/share/exact-r2-kit/env.sh" ] || . "$HOME/.local/share/exact-r2-kit/env.sh"'
for profile in "$HOME/.profile" "$HOME/.bashrc"; do
  touch "$profile"
  grep -Fqx "$hook" "$profile" || printf '\\n%s\\n' "$hook" >> "$profile"
done
cat > "$HOME/.local/bin/exact" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
[ ! -r "$HOME/.local/share/exact-r2-kit/env.sh" ] || . "$HOME/.local/share/exact-r2-kit/env.sh"
use_game_cache() {
  [[ \${EXACT_REF:-} =~ ^[a-f0-9]{40}$ ]] || return 1
  local cache="$HOME/.cache/exact-r2-kit/game-web-$EXACT_REF"
  if [[ ! -d $cache ]]; then
    (
      flock -w 180 9 || exit 1
      [[ ! -d $cache ]] || exit 0
      pointer=$(curl -fsSL --max-time 8 "$EXACT_R2_BASE_URL/current/game-web.json") || exit 1
      prefix=$(printf '%s' "$pointer" | bun -e 'const p = await Bun.stdin.json(); if (p.ref !== process.env.EXACT_REF || !/^versions\\/game-web\\/[a-zA-Z0-9_-]+$/.test(p.prefix)) process.exit(1); console.log(p.prefix)') || exit 1
      stage=$(mktemp -d "$cache.XXXXXX") || exit 1
      trap 'rm -rf -- "$stage"' EXIT
      curl -fsSL --retry 2 --retry-max-time 240 --connect-timeout 10 --max-time 240 "$EXACT_R2_BASE_URL/$prefix/game-web.tar.zst" |
        zstd -dc | tar -xf - -C "$stage" || exit 1
      [[ -d $stage/.cargo && -d $stage/.cache/exact-native/cargo ]] || exit 1
      mv "$stage" "$cache"
    ) 9>"$cache.lock" || return 1
  fi
  export CARGO_HOME="$cache/.cargo" CARGO_TARGET_DIR="$cache/.cache/exact-native/cargo"
  export CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR" EXACT_GAME_CACHE_READY=1
  export PATH="$CARGO_HOME/bin:$PATH"
}
if [[ \${1:-} == --prefetch-game-cache ]]; then
  use_game_cache
  exit 0
fi
if [ -f exact.mjs ]; then
  case "\${1:-}" in
    dev|web|web-build|test|test-rust|prove|run|android|ios|mac|linux|windows)
      if [[ " $* " != *' --help '* && " $* " != *' -h '* ]] && bun -e '
        const manifest = await Bun.file("app.json").json().catch(() => null);
        if (manifest?.game) process.exit(0);
        if (!(await Bun.file("logic/src/lib.rs").exists())) process.exit(1);
        const { gameDefaults } = await import(process.env.EXACT + "/game/app/shells.mjs");
        process.exit(gameDefaults(process.cwd()) ? 0 : 1);
      ' 2>/dev/null; then
        use_game_cache || echo 'Exact game cache unavailable. Building with the installed toolchain.' >&2
      fi
      ;;
  esac
  exec bun exact.mjs "$@"
fi
exec bun "$EXACT/scripts/exact.mjs" "$@"
CLI
chmod 755 "$HOME/.local/bin/exact"
`;
