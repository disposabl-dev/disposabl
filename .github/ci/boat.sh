#!/usr/bin/env bash
set -euo pipefail

upstream=https://github.com/expo/exact.git
name=exact-dev
script_dir=$(cd "$(dirname "$0")" && pwd)

if [[ ${1:-} == prepare ]]; then
  ref=${2:?Expected an Exact commit}
  bun_version=${3:?Expected a Bun version}
  [[ $ref =~ ^[0-9a-f]{40}$ && $bun_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
  prep_started=$SECONDS
  step_t0=$SECONDS
  log_step() {
    local now=$SECONDS
    printf '==> [boat prepare +%ds] %s\n' "$((now - prep_started))" "$1"
    step_t0=$now
  }
  log_done() {
    local now=$SECONDS
    printf '    done (%ds, total +%ds): %s\n' "$((now - step_t0))" "$((now - prep_started))" "$1"
  }

  root="$HOME/.local/share/exact-boat"
  bin="$HOME/.local/bin"
  mkdir -p "$root" "$bin" "$HOME/.cache"
  export BUN_INSTALL="$HOME/.local"

  log_step "Ensure Bun $bun_version and Exact SDK $ref"
  if [[ "$("$bin/bun" --version 2>/dev/null || true)" != "$bun_version" ]]; then
    curl -fsSL --retry 3 https://bun.sh/install | bash -s "bun-v$bun_version"
  fi
  if [[ -d "$root/sdk/.git" ]]; then
    # Update the existing checkout in-place so unchanged source files keep their mtimes
    # and Cargo/Swift/Bun reuse existing build artifacts and node_modules on warm snapshots.
    if ! (
      git -C "$root/sdk" fetch -q --depth=1 "$upstream" "$ref" &&
      git -C "$root/sdk" checkout -q --force --detach FETCH_HEAD &&
      git -C "$root/sdk" clean -fdq
    ); then
      rm -rf -- "$root/sdk"
    fi
  fi
  bash "$script_dir/checkout.sh" "$ref" "$root/sdk"
  log_done "Bun + Exact checkout"

  cat > "$root/env.sh" <<'ENV'
exact_root="$HOME/.local/share/exact-boat"
export EXACT="$exact_root/sdk"
export CARGO_HOME="$exact_root/cargo" RUSTUP_HOME="$exact_root/rustup"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$exact_root/target}"
export CARGO_BUILD_BUILD_DIR="${CARGO_BUILD_BUILD_DIR:-$CARGO_TARGET_DIR}"
boat_jobs=$(nproc 2>/dev/null || echo 4)
if (( boat_jobs > 1 )); then boat_jobs=$((boat_jobs - 1)); fi
export CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-$boat_jobs}"
unset boat_jobs
export ANDROID_HOME="$exact_root/android" ANDROID_SDK_ROOT="$exact_root/android"
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export GRADLE_USER_HOME="$exact_root/gradle"
export EXACT_APPLE_ROOT="${EXACT_APPLE_ROOT:-$exact_root/apple}"
export RUNNER_TEMP="${RUNNER_TEMP:-$exact_root/tmp}"
exact_boat_path="$HOME/.local/bin:$CARGO_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools"
if [ -r "$EXACT_APPLE_ROOT/swift-sdk.json" ]; then
  export EXACT_APPLE_SDK="$EXACT_APPLE_ROOT" EXACT_APPLE_LLVM_BIN=/usr/lib/llvm-23/bin
  exact_boat_path="$exact_boat_path:$EXACT_APPLE_ROOT/bin:$EXACT_APPLE_ROOT/swift/usr/bin:$EXACT_APPLE_LLVM_BIN"
fi
case "$PATH" in
  "$exact_boat_path"|"$exact_boat_path":*) ;;
  *) export PATH="$exact_boat_path:$PATH" ;;
esac
export CHROME=/usr/bin/google-chrome
# Exact's browser profile lock requires real directories, separate from the SDK cache symlink.
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache/exact-boat}"
mkdir -p "$HOME/.cache" "$XDG_CACHE_HOME" "$RUNNER_TEMP"
ln -sfnT "$exact_root/cache" "$HOME/.cache/exact"
ENV
  login_hook='[ ! -r "$HOME/.local/share/exact-boat/env.sh" ] || . "$HOME/.local/share/exact-boat/env.sh"'
  for profile in "$HOME/.profile" "$HOME/.bashrc"; do
    grep -Fqx "$login_hook" "$profile" || printf '\n%s\n' "$login_hook" >> "$profile"
  done
  mkdir -p "$root/cache" "$root/cargo/bin"
  if [[ ! -x "$root/cargo/bin/rustup" ]]; then
    install -m 755 "$(command -v rustup)" "$root/cargo/bin/rustup"
  fi
  for tool in cargo rustc rustdoc rustfmt cargo-fmt cargo-clippy clippy-driver; do
    ln -f "$root/cargo/bin/rustup" "$root/cargo/bin/$tool"
  done
  source "$root/env.sh"
  cat > "$bin/exact" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
source "$HOME/.local/share/exact-boat/env.sh"
case "${1:-}" in
  ios|mac)
    [[ -f exact.mjs ]] || { echo 'Run this command from an Exact app directory.' >&2; exit 1; }
    if [[ $(findmnt -n -o SOURCE -T "$HOME") == ascii-lazyfs ]]; then
      echo 'Boat is restoring the compiler cache before this build.' >&2
      deadline=$((SECONDS + 900))
      while [[ $(findmnt -n -o SOURCE -T "$HOME") == ascii-lazyfs ]]; do
        (( SECONDS < deadline )) || { echo 'Boat restore timed out. Check the sandbox with boat info.' >&2; exit 1; }
        sleep 2
      done
    fi
    [[ $1 != mac ]] || export EXACT_IDENTITY="${EXACT_IDENTITY:--}"
    exec bun exact.mjs "$@" ;;
  *) exec bun "$EXACT/scripts/exact.mjs" "$@" ;;
esac
CLI
  chmod +x "$bin/exact"
  cd "$EXACT"

  log_step "exact setup --platform web"
  exact setup --platform web
  log_done "exact setup --platform web"

  log_step "prepare-android"
  bash "$0" prepare-android
  log_done "prepare-android"

  install -m 755 "$0" "$root/boat-smoke.sh"
  for file in native.sh apple-linux.sh apple-linux-compat.py swift-6-release.asc game-cache.sh r2-prune.sh; do
    install -m 644 "$script_dir/$file" "$root/$file"
  done
  chmod +x "$root/game-cache.sh" "$root/r2-prune.sh"

  log_step "prepare Apple Linux cross-SDKs (ios, macos)"
  for platform in ios macos; do bash "$root/native.sh" prepare "$platform"; done
  bash "$0" register-apple
  # The first source runs before the shared Darwin SDK exists on a fresh VM.
  # Refresh this shell's Apple tool paths for the game builds below.
  source "$root/env.sh"
  test -x "$EXACT_APPLE_LLVM_BIN/llvm-otool" || { echo 'Apple cross-build setup did not provide llvm-otool.' >&2; exit 1; }
  log_done "Apple Linux cross-SDKs"

  log_step "smoke build (android, ios, macos, web)"
  bash "$root/boat-smoke.sh" smoke "$ref" all
  log_done "smoke build"

  # Always pull/pre-warm the Exact game cache (all exact/game* crates) in the Boat snapshot.
  # On fresh snapshots, hydrate Cargo registry + wasm-bindgen from R2 before warming.
  if [[ ! -d "$CARGO_HOME/registry" || ! -x "$CARGO_HOME/bin/wasm-bindgen" ]]; then
    log_step "hydrate Cargo registry & wasm-bindgen from R2 game-web"
    EXACT_REF="$ref" GAME_CACHE_DEST_HOME="$HOME" bash "$root/game-cache.sh" restore web || true
    if [[ -d "$HOME/.cargo/registry" && ! -d "$CARGO_HOME/registry" ]]; then
      cp -a "$HOME/.cargo/registry" "$CARGO_HOME/registry" 2>/dev/null || true
    fi
    if [[ -x "$HOME/.cargo/bin/wasm-bindgen" && ! -x "$CARGO_HOME/bin/wasm-bindgen" ]]; then
      cp -p "$HOME/.cargo/bin/wasm-bindgen" "$CARGO_HOME/bin/wasm-bindgen" 2>/dev/null || true
    fi
    rm -rf "$HOME/.cache/exact-native" "$HOME/.cargo/registry" "$HOME/.cargo/git" 2>/dev/null || true
    log_done "hydrate from R2 game-web"
  fi
  for game_plat in web android ios macos; do
    log_step "game-cache warm $game_plat"
    bash "$root/game-cache.sh" warm "$game_plat"
    if [[ "$game_plat" == android ]]; then
      (cd "$EXACT/host/android" && ./gradlew --stop) || true
    fi
    log_done "game-cache warm $game_plat"
  done
  rm -rf "$RUNNER_TEMP"/exact-game-seed.* "$RUNNER_TEMP"/game-cache-* "$RUNNER_TEMP"/wasm-bindgen.* 2>/dev/null || true
  printf '%s\n' "$ref" > "$root/game-warmed"
  printf '%s\n' "$ref" > "$root/prepared"
  printf '==> Boat snapshot disk summary (total prepare %ds, CARGO_BUILD_JOBS=%s):\n' "$((SECONDS - prep_started))" "${CARGO_BUILD_JOBS:-unset}"
  df -h "$HOME" || true
  du -sh "$root"/* 2>/dev/null || true
  exit
fi

# Exact selects the target triple from one Darwin bundle for app-local commands.
if [[ ${1:-} == register-apple ]]; then
  source "$HOME/.local/share/exact-boat/env.sh"
  cd "$EXACT_APPLE_ROOT"
  jq -n --slurpfile ios ios/swift-sdk.json --slurpfile macos macos/swift-sdk.json '
    def targets($sdk; $dir): $sdk.targetTriples | map_values(
      .sdkRootPath |= ($dir + "/" + .) | .swiftResourcesPath |= ($dir + "/" + .) |
      .toolsetPaths |= map($dir + "/" + .));
    {schemaVersion: "4.0", targetTriples: (targets($ios[0]; "ios") + targets($macos[0]; "macos"))}
  ' > swift-sdk.json.tmp
  ln -sfnT ios/toolset toolset
  mv swift-sdk.json.tmp swift-sdk.json
  swift_sdks="${XDG_CONFIG_HOME:+$XDG_CONFIG_HOME/swiftpm}"
  swift_sdks="${swift_sdks:-$HOME/.swiftpm}/swift-sdks"
  mkdir -p "$swift_sdks"
  ln -sfnT "$EXACT_APPLE_ROOT" "$swift_sdks/darwin.artifactbundle"
  # Exact's game packager verifies preserved Mach-O assets with codesign.
  cat > "$EXACT_APPLE_ROOT/bin/codesign" <<'CODESIGN'
#!/usr/bin/env bash
exec bun --no-env-file -e '
  const { spawnSync } = await import("node:child_process");
  const argv = process.argv.slice(1);
  if (argv.length === 3 && argv[0] === "--verify" && argv[1] === "--strict") {
    const verifier = process.env.EXACT_APPLE_CODESIGN ?? "rcodesign";
    const result = spawnSync(verifier, ["verify", argv[2]], { encoding: "utf8" });
    if (result.error) throw result.error;
    if (result.status === 0) process.exit(0);
    const emptyCms = ["CMS error: missing further values (at position 0)", "no cryptographic signature present"]
      .includes(result.stdout.trim());
    // rcodesign reports an empty CMS as an error even for a valid ad-hoc signature.
    // Accept that sole diagnostic only after confirming the signature is ad hoc.
    if (result.status === 1 && emptyCms) {
      const info = spawnSync(verifier, ["print-signature-info", "--config-file", "/dev/null", argv[2]], { encoding: "utf8" });
      const flags = /^\s*flags: CodeSignatureFlags\([^\n)]*\bADHOC\b[^\n)]*\)$/m;
      if (info.status === 0 && flags.test(info.stdout) && /^\s*cms: null$/m.test(info.stdout)) process.exit(0);
    }
    process.stderr.write(`${result.stdout}${result.stderr}`);
    process.exit(result.status ?? 1);
  }
  const { appleCommand } = await import(`${process.env.EXACT}/host/apple/toolchain.mjs`);
  const [command, args, options] = appleCommand("codesign", argv, { stdio: "inherit" });
  if (command === "codesign") throw new Error("Unsupported Boat codesign arguments");
  const result = spawnSync(command, args, options);
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
' -- "$@"
CODESIGN
  chmod 755 "$EXACT_APPLE_ROOT/bin/codesign"
  exit
fi

if [[ ${1:-} == prepare-android ]]; then
  source "$HOME/.local/share/exact-boat/env.sh"
  mkdir -p "$GRADLE_USER_HOME"
  cpus=$(nproc 2>/dev/null || echo 4)
  gradle_workers=2
  gradle_xmx=3g
  if (( cpus >= 8 )); then
    gradle_workers=4
    gradle_xmx=4g
  fi
  printf '%s\n' "org.gradle.jvmargs=-Xmx${gradle_xmx} -Dfile.encoding=UTF-8" "org.gradle.workers.max=${gradle_workers}" > "$GRADLE_USER_HOME/gradle.properties"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  if [[ ! -x "$JAVA_HOME/bin/java" ]]; then
    sudo -n apt-get -q -o Acquire::Retries=3 update
    sudo -n apt-get -qy -o Acquire::Retries=3 install --no-install-recommends openjdk-21-jdk-headless
  fi
  tools="$ANDROID_HOME/cmdline-tools/latest"
  if [[ ! -x "$tools/bin/sdkmanager" ]]; then
    mkdir -p "$(dirname "$tools")"
    curl -fsSL --retry 3 https://dl.google.com/android/repository/commandlinetools-linux-16111833_latest.zip -o "$work/android.zip"
    printf '%s  %s\n' e025545c62a8e64c7559119566a569fb1dec5f60 "$work/android.zip" | sha1sum -c -
    unzip -q "$work/android.zip" -d "$work"
    rm -rf -- "$tools"
    mv "$work/cmdline-tools" "$tools"
  fi
  sdk="$tools/bin/sdkmanager"
  if [[ ! -x "$ANDROID_HOME/platform-tools/adb" || ! -d "$ANDROID_HOME/platforms/android-37.2" || ! -d "$ANDROID_HOME/ndk/27.3.13750724" ]]; then
    (set +o pipefail; yes | "$sdk" --sdk_root="$ANDROID_HOME" --licenses >/dev/null)
    "$sdk" --sdk_root="$ANDROID_HOME" 'platform-tools' 'platforms;android-37.2' 'ndk;27.3.13750724'
  fi
  if ! bash "$script_dir/android-tools.sh" path >/dev/null 2>&1; then
    bash "$script_dir/android-tools.sh" install
  fi
  cd "$EXACT"
  rustup target add aarch64-linux-android x86_64-linux-android
  cargo run --locked --manifest-path vendor/ibex/crates/hermes-lean-sys-installer/Cargo.toml -- \
    --target aarch64-linux-android --target x86_64-linux-android
  exit
fi

if [[ ${1:-} == smoke ]]; then
  expected_cpus=${BOAT_EXPECTED_CPUS:-8}
  expected_mem_min=${BOAT_EXPECTED_MEM_MIN_KB:-14000000}
  expected_mem_max=${BOAT_EXPECTED_MEM_MAX_KB:-18000000}
  test "$(nproc)" -eq "$expected_cpus"
  awk -v min="$expected_mem_min" -v max="$expected_mem_max" '/MemTotal/ {exit !($2 >= min && $2 <= max)}' /proc/meminfo
  source "$HOME/.local/share/exact-boat/env.sh"
  test "$(git -C "$EXACT" rev-parse HEAD)" = "$2"
  for path in "$HOME"/{.netrc,.git-credentials,.config/gh/hosts.yml,.codex/auth.json,.claude/.credentials.json,.local/share/x86sim/runtimes}; do
    [[ ! -e $path ]] || { echo "Unexpected snapshot path: $path" >&2; exit 1; }
  done
  fixture=$(mktemp -d)
  trap 'rm -rf "$fixture"' EXIT
  exact new "$fixture/app" --with ios,mac,android --name BoatSmoke --bundle-id dev.boat.exact.smoke
  cd "$fixture/app"
  mkdir -p assets
  cp "$EXACT/apps/spark/assets/icon.png" assets/icon.png
  jq '.icons=[{src:"assets/icon.png",type:"image/png",sizes:"1024x1024"}] | .deploy.store.ios="0" | .deploy.store.macos="0"' app.json > "$fixture/manifest"
  mv "$fixture/manifest" app.json
  if [[ ${3:-} == android || ${3:-} == all ]]; then
    test ! -e "$ANDROID_HOME/emulator"
    test ! -e "$ANDROID_HOME/system-images"
    export ANDROID_USER_HOME="$fixture/android-home"
    time bun exact.mjs android --no-install --json > android.json
    apk=$(jq -er '.path | select(endswith(".apk"))' android.json)
    test -s "$apk"
    unzip -tq "$apk"
    # Release the Android build daemons before compiling Swift.
    (cd "$EXACT/host/android" && ./gradlew --stop)
  fi
  if [[ ${3:-} == all ]]; then
    export RUNNER_TEMP="$fixture/runner"
    mkdir -p "$RUNNER_TEMP"
    time bun exact.mjs ios --device --release --unsigned --archive "$fixture/app.ipa" --json > "$fixture/ios.json"
    unzip -tq "$fixture/app.ipa" >/dev/null
    unzip -q "$fixture/app.ipa" 'Payload/*' -d "$fixture/ios"
    bundles=("$fixture"/ios/Payload/*.app)
    [[ ${#bundles[@]} == 1 && -d "${bundles[0]}" ]]
    source "$script_dir/apple-linux.sh"
    apple_verify_bundle "${bundles[0]}" ios "$fixture"
    time EXACT_IDENTITY=- bun exact.mjs mac --release --json > "$fixture/mac.json"
    bundle=$(jq -er '.path | select(endswith(".app"))' "$fixture/mac.json")
    test -d "$bundle"
    apple_verify_bundle "$bundle" macos "$fixture"
  fi
  time bun exact.mjs web-build --out dist
  test -s dist/shell.html
  exit
fi

# CI passes BOAT_API_KEY to the controller only. The sandbox receives public inputs.
if [[ -n ${BOAT_API_KEY:-} ]]; then
  printf '%s\n' "$BOAT_API_KEY" | boat login --key-stdin
fi
ref=${EXACT_REF:-$(git ls-remote "$upstream" HEAD | cut -f1)}
bun_version=${BUN_VERSION:-1.4.5}
machine_type=${BOAT_MACHINE_TYPE:-large}
case "$machine_type" in
  large)
    expected_cpus=8 expected_mem_min=14000000 expected_mem_max=18000000 machine_desc='8 vCPU, 16 GB' ;;
  default)
    expected_cpus=4 expected_mem_min=7000000 expected_mem_max=9000000 machine_desc='4 vCPU, 8 GB' ;;
  xlarge)
    expected_cpus=16 expected_mem_min=28000000 expected_mem_max=36000000 machine_desc='16 vCPU, 32 GB' ;;
  *)
    echo "Unsupported BOAT_MACHINE_TYPE: $machine_type" >&2; exit 2 ;;
esac

total_started=$SECONDS
producer=
sandbox=
trap 'if [[ -n $sandbox ]]; then boat stop "$sandbox" >&2 || true; fi
      if [[ -n $producer ]]; then boat stop "$producer" >&2 || true; fi' EXIT
ready_id() {
  jq -ers 'map(select(.event == "ready") | .id) | first // error("Boat did not become ready")'
}
wait_for() {
  local id=$1 predicate=$2 deadline=$((SECONDS + 900)) state
  while (( SECONDS < deadline )); do
    state=$(boat info "$id" --json)
    if jq -e "$predicate" <<<"$state" >/dev/null; then return; fi
    sleep 3
  done
  echo "Boat timeout waiting for $predicate on $id" >&2
  return 1
}

common_files=(
  --file "/tmp/exact-boat.sh=$script_dir/boat.sh"
  --file "/tmp/checkout.sh=$script_dir/checkout.sh"
  --file "/tmp/android-tools.sh=$script_dir/android-tools.sh"
  --file "/tmp/native.sh=$script_dir/native.sh"
  --file "/tmp/apple-linux.sh=$script_dir/apple-linux.sh"
  --file "/tmp/apple-linux-compat.py=$script_dir/apple-linux-compat.py"
  --file "/tmp/swift-6-release.asc=$script_dir/swift-6-release.asc"
  --file "/tmp/game-cache.sh=$script_dir/game-cache.sh"
  --file "/tmp/r2-prune.sh=$script_dir/r2-prune.sh"
)

build_mode=fresh
if [[ "${BOAT_FRESH:-0}" != "1" ]] && boat snapshot shares "$name" --json >/dev/null 2>&1; then
  echo "Warm-starting producer ($machine_type: $machine_desc) from saved snapshot '$name'..."
  if producer=$(boat new --from "$name" --type "$machine_type" --no-env --ttl 10800 --name exact-snapshot-producer --json "${common_files[@]}" | ready_id); then
    build_mode=incremental
  else
    echo "Failed to warm-start from saved snapshot '$name'; falling back to fresh $machine_type VM." >&2
    producer=
  fi
fi
if [[ -z "$producer" ]]; then
  echo "Starting fresh producer ($machine_type: $machine_desc)..."
  producer=$(boat new --type "$machine_type" --no-env --ttl 10800 --name exact-snapshot-producer --json "${common_files[@]}" | ready_id)
  build_mode=fresh
fi

wait_for "$producer" '.sandbox.hydrated == true'
prep_t0=$SECONDS
boat exec --timeout 7200 --stream "$producer" -- env \
  BOAT_EXPECTED_CPUS="$expected_cpus" \
  BOAT_EXPECTED_MEM_MIN_KB="$expected_mem_min" \
  BOAT_EXPECTED_MEM_MAX_KB="$expected_mem_max" \
  bash /tmp/exact-boat.sh prepare "$ref" "$bun_version"
prep_elapsed=$((SECONDS - prep_t0))
boat stop "$producer"
wait_for "$producer" '.sandbox.state == "stopped" and .sandbox.stop.status == "completed" and .sandbox.holdsCreatorLogins == false'

started=$SECONDS
sandbox=$(boat fork --wait --no-env --no-snapshots --type "$machine_type" --ttl 7200 --json "$producer" | ready_id)
echo "Boat shell ready in $((SECONDS - started))s"
wait_for "$sandbox" '.sandbox.hydrated == true'
boat exec --timeout 5400 --stream "$sandbox" -- bash -lc '
  set -e
  root="$HOME/.local/share/exact-boat"
  test "$EXACT" = "$root/sdk"
  test "$ANDROID_HOME" = "$root/android"
  test "$RUSTUP_HOME" = "$root/rustup"
  test "$CARGO_BUILD_BUILD_DIR" = "$CARGO_TARGET_DIR"
  test "$(cat "$root/game-warmed")" = "$1"
  test -x "$CARGO_HOME/bin/wasm-bindgen"
  test "$(command -v rustup)" = "$root/cargo/bin/rustup"
  test -x "$EXACT_APPLE_ROOT/swift/usr/bin/swiftc"
  test -x "$EXACT_APPLE_ROOT/bin/xtool"
  test -r "$EXACT_APPLE_SDK/ios/swift-sdk.json" && test -r "$EXACT_APPLE_SDK/macos/swift-sdk.json"
  test "$(command -v xcrun)" = "$EXACT_APPLE_ROOT/bin/xcrun"
  exec env BOAT_EXPECTED_CPUS="$2" BOAT_EXPECTED_MEM_MIN_KB="$3" BOAT_EXPECTED_MEM_MAX_KB="$4" \
    bash "$root/boat-smoke.sh" smoke "$1" all
' boat-smoke "$ref" "$expected_cpus" "$expected_mem_min" "$expected_mem_max"
verify_elapsed=$((SECONDS - started))
echo "Boat Android, Apple, and web builds and hydration verified in ${verify_elapsed}s (mode=${build_mode}, prepare=${prep_elapsed}s, total=$((SECONDS - total_started))s)"
boat stop "$sandbox"
sandbox=

boat snapshot "$producer" "$name"
producer=
total_elapsed=$((SECONDS - total_started))
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
  {
    printf 'Exact `%s` passed a `%s` Boat build & restore (`%s`: %s) in **%ds** (prepare %ds, fork+verify %ds).\n\n' \
      "$ref" "$build_mode" "$machine_type" "$machine_desc" "$total_elapsed" "$prep_elapsed" "$verify_elapsed"
    shares=$(boat snapshot shares "$name" --json)
    if jq -e 'any(.shares[]; .status == "active")' <<<"$shares" >/dev/null; then
      printf 'The existing share code now deploys this snapshot.\n\n'
      printf '```sh\nboat new --type %s --no-env --from "$EXACT_BOAT_SHARE_CODE"\n```\n' "$machine_type"
    else
      share_code=$(boat snapshot share "$name" --json | jq -er '.shareCode | select(startswith("bsh_"))')
      printf '```sh\nboat new --type %s --no-env --from %s\n```\n' "$machine_type" "$share_code"
    fi
  } >> "$GITHUB_STEP_SUMMARY"
fi
