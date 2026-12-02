#!/usr/bin/env bash
# Dedicated single-platform fallback runner invoked in parallel by deploy.yml's `native-fallback` matrix.
# Each platform that required full native compilation (custom Rust/Swift/Kotlin/GPU/Widgets/Games)
# runs on its own fresh Ubuntu runner with full CPU and disk headroom instead of blocking sequentially.
set -euo pipefail

plat=${1:?Expected android, ios, macos, linux, or windows}
case "$plat" in android|ios|macos|linux|windows) ;; *) echo "Unsupported fallback platform: $plat" >&2; exit 2 ;; esac

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}
cd "$root"

: "${RUNNER_TEMP:?}" "${EXACT_REF:?}" "${EXACT_CACHE_TAGS:?}"
EVENT_NAME=${GITHUB_EVENT_NAME:?}
IS_PR=false; [[ "$EVENT_NAME" == pull_request ]] && IS_PR=true
IS_GAME=false; [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && IS_GAME=true
export PLATFORM="$plat" EXACT_GAME_APP=$([[ "$IS_GAME" == true ]] && echo 1 || echo 0)

STATUS_DIR="$RUNNER_TEMP/fallback-status"
mkdir -p "$STATUS_DIR"

report_platform() {
  local url=${1:-} status=$2
  [[ "$EVENT_NAME" == push ]] || return 0
  if [[ "$status" == done ]]; then
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" build
    echo "done" > "$STATUS_DIR/$plat.reported"
  else
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" build || true
    if [[ "$status" == error ]]; then echo "error" > "$STATUS_DIR/$plat.reported"; fi
  fi
}

report_pr_result() {
  local res=$1 url=${2:-}
  [[ "$IS_PR" == true && "${REPORT_PR:-false}" == true && -n "${REPORT_ORIGIN:-}" ]] || return 0
  local native_results
  native_results=$(jq -cn --arg p "$plat" --arg r "$res" --arg u "$url" '{($p): {result: $r, url: $u}}')
  WEB_PLATFORMS='[]' \
  NATIVE_PLATFORMS=$(jq -cn --arg p "$plat" '[$p]') \
  REPORT_FINISHED=true \
  NATIVE_RESULTS="$native_results" \
    bash "$ci_dir/report-pr.sh" || true
  echo "$res" > "$STATUS_DIR/$plat.pr-reported"
}

finalize_on_exit() {
  if [[ "$EVENT_NAME" == push && ! -f "$STATUS_DIR/$plat.reported" ]]; then
    report_platform '' error
  fi
  if [[ "$IS_PR" == true && ! -f "$STATUS_DIR/$plat.pr-reported" ]]; then
    report_pr_result fail ''
  fi
}
trap finalize_on_exit EXIT

load_env() {
  local line k v
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == *=* ]] || continue
    k=${line%%=*} v=${line#*=}
    export "$k=$v"
  done < "$1"
}

prepare_pr_manifest() {
  bun -e '
    import { generateKeyPairSync } from "node:crypto";
    import { readFileSync, writeFileSync } from "node:fs";
    const pr = process.env.PR_NUMBER;
    if (!/^[1-9][0-9]*$/.test(pr ?? "")) throw new Error("Numeric PR_NUMBER required");
    const m = JSON.parse(readFileSync("app.json", "utf8"));
    const suffix = `.pr${pr}`, tag = ` #${pr}`;
    const addSuffix = (v) => typeof v === "string" && !v.endsWith(suffix) ? v + suffix : v;
    const addTag = (v) => typeof v === "string" && !v.endsWith(tag) ? v + tag : v;
    m.id = addSuffix(m.id);
    if (m.app?.id) m.app.id = addSuffix(m.app.id);
    if (m.host?.android?.id) m.host.android.id = addSuffix(m.host.android.id);
    m.name = addTag(m.name);
    if (m.short_name) m.short_name = addTag(m.short_name);
    if (m.app?.name) m.app.name = addTag(m.app.name);
    if (m.game !== undefined && m.game !== null) {
      const store = { ...m.deploy?.store };
      for (const k of Object.keys(store)) store[k] = "0";
      m.deploy = {
        ...m.deploy,
        store: { ...store, ios: "0", macos: "0", android: "0", linux: "0", windows: "0" },
      };
      delete m.deploy.channel;
      delete m.deploy.channels;
      delete m.deploy.signing;
    } else {
      const pk = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
      const ch = `pr-${pr}`;
      m.deploy = {
        activate: "immediate", ...m.deploy,
        store: { ...m.deploy?.store, ios: "A", macos: "A", android: "A", linux: "A", windows: "0" },
        channel: ch, channels: { [ch]: "appdrop" },
        signing: { key: "ci", keys: { ci: pk } },
      };
    }
    writeFileSync("app.json", JSON.stringify(m, null, 2) + "\n");
  '
  export EXACT_UPDATE_TRUST=production
  if [[ "$IS_GAME" != true ]]; then export EXACT_UPDATE_GENESIS=1; fi
  export EXACT_VERSION=$(jq -er '.version // "0.1.0"' app.json)
}

ensure_pr_android_signing() {
  local existing dir pw ks
  existing=$(source "$ci_dir/convex-env.sh" && convex_env get ANDROID_APK_SIGNING)
  if [[ -n "$existing" ]]; then return 0; fi
  dir=$(mktemp -d "$RUNNER_TEMP/pr-ks.XXXXXX")
  pw=$(openssl rand -hex 16)
  [[ -z "${GITHUB_ACTIONS:-}" ]] || printf '::add-mask::%s\n' "$pw"
  keytool -genkeypair -noprompt -storetype PKCS12 -keystore "$dir/key.p12" \
    -storepass "$pw" -keypass "$pw" -alias android -keyalg RSA -keysize 2048 \
    -dname "CN=Disposabl PR $PR_NUMBER" -validity 30 >/dev/null 2>&1
  ks=$(base64 -w0 "$dir/key.p12")
  rm -rf "$dir"
  jq -cn --arg password "$pw" --arg keystore "$ks" '{password: $password, keystore: $keystore}' |
    (source "$ci_dir/convex-env.sh" && convex_env set ANDROID_APK_SIGNING)
}

# 1. Reclaim runner disk bloat + bootstrap SDK checkout, backend deps, app deps, appdrop CLI, and OTA tools in parallel
pid_disk="" pid_checkout="" pid_backend="" pid_app="" pid_appdrop="" pid_ota=""
ORIGINS_ENV=""

if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  free_dirs=(/usr/share/dotnet /opt/ghc /usr/local/share/boost)
  [[ "$plat" != android ]] && free_dirs+=(/usr/local/lib/android)
  (sudo rm -rf "${free_dirs[@]}" 2>/dev/null || true) &
  pid_disk=$!
fi

FB_ENV="$RUNNER_TEMP/fb-$plat.env"; : > "$FB_ENV"
(GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout) &
pid_checkout=$!

if [[ -z "${CONVEX_ORIGIN:-}" || -z "${CONVEX_SITE_ORIGIN:-}" ]]; then
  ORIGINS_ENV=$(mktemp "$RUNNER_TEMP/origins.XXXXXX"); chmod 600 "$ORIGINS_ENV"
  (cd "$root/packages/backend" && bun install --frozen-lockfile --silent && EXACT_BACKEND_DEPS_READY=1 GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins) &
  pid_backend=$!
else
  (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) &
  pid_backend=$!
fi

if [[ "$plat" == android || "$plat" == ios || "$plat" == macos ]]; then
  (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 &
  pid_appdrop=$!
fi

if [[ "$IS_PR" != true && "$IS_GAME" != true && "$plat" != windows ]]; then
  OTA_ENV="$RUNNER_TEMP/ota-$plat.env"; : > "$OTA_ENV"
  (GITHUB_ENV="$OTA_ENV" bash "$ci_dir/setup.sh" web ota) &
  pid_ota=$!
fi

wait "$pid_checkout"
load_env "$FB_ENV"
export CARGO_TARGET_DIR="$HOME/.cache/exact-native/cargo"
mkdir -p "$root/apps/apps/.exact"
ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"
(cd "$root/apps/apps" && bun install --frozen-lockfile --silent) &
pid_app=$!

[[ -n "$pid_backend" ]] && wait "$pid_backend" && export EXACT_BACKEND_DEPS_READY=1
[[ -n "$pid_app" ]] && wait "$pid_app" && export EXACT_APP_DEPS_READY=1
[[ -n "$pid_appdrop" ]] && wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]] && \
  export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" || true
[[ -n "$pid_ota" ]] && wait "$pid_ota" && [[ -f "${OTA_ENV:-}" ]] && load_env "$OTA_ENV"
[[ -n "$pid_disk" ]] && wait "$pid_disk" || true

if [[ -n "$ORIGINS_ENV" && -f "$ORIGINS_ENV" ]]; then
  load_env "$ORIGINS_ENV"
  rm -f "$ORIGINS_ENV"
fi
if [[ -n "${CONVEX_SELF_HOSTED_URL:-}" ]]; then unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT; fi

cd "$root/apps/apps"

# 2. Configure manifest and build env for this platform
plans_raw=${FALLBACK_PLANS_JSON:-'{}'}
plan_json=$(jq -c --arg p "$plat" '.[$p] // {}' <<< "$plans_raw")
plan_channel=$(jq -r '.channel // empty' <<< "$plan_json")
plan_version=$(jq -r '.version // empty' <<< "$plan_json")
plan_trust=$(jq -r '.trust // "production"' <<< "$plan_json")
plan_genesis=$(jq -r '.genesis // empty' <<< "$plan_json")
plan_win_fp=$(jq -r '.windowsFingerprint // empty' <<< "$plan_json")

if [[ "$IS_PR" == true ]]; then
  prepare_pr_manifest
  [[ "$plat" == android ]] && ensure_pr_android_signing
elif [[ "$IS_GAME" == true ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust" EXACT_GAME_APP=1
  export EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -n "$plan_win_fp" ]] && export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  if jq -e '(.deploy.store // {}) | to_entries | any(.value != "0")' app.json >/dev/null 2>&1; then
    jq '.deploy.store |= with_entries(.value = "0")' app.json > app.json.tmp && mv app.json.tmp app.json
  fi
elif [[ "$plat" == windows ]]; then
  export EXACT_UPDATE_TRUST="$plan_trust"
  export EXACT_VERSION="${plan_version:-$(jq -er '.version // "0.1.0"' app.json)}"
  [[ -n "$plan_win_fp" ]] && export EXACT_WINDOWS_FINGERPRINT="$plan_win_fp"
  UPDATES_MJS="$ci_dir/updates.mjs" bun --no-env-file -e '
    import { readFileSync } from "node:fs";
    const { ensureAppEntry } = await import(process.env.UPDATES_MJS);
    ensureAppEntry(process.cwd(), JSON.parse(readFileSync("app.json", "utf8")));
  '
else
  if [[ -n "$plan_channel" ]]; then
    CFG_ENV="$RUNNER_TEMP/cfg-$plat.env"; : > "$CFG_ENV"
    GITHUB_ENV="$CFG_ENV" bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED \
      bun --no-env-file "$ci_dir/updates.mjs" configure "$plat" "$plan_channel"
    load_env "$CFG_ENV"
  else
    PLAN_OUT="$RUNNER_TEMP/plan-$plat.out"; PLAN_ENV="$RUNNER_TEMP/plan-$plat.env"
    : > "$PLAN_OUT"; : > "$PLAN_ENV"
    GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
      bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED \
      bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"
    load_env "$PLAN_ENV"
  fi
fi

# 3. Prepare toolchain + restore cached Cargo/SDK tree, build, publish, and seed OTA
bash "$ci_dir/native.sh" prepare "$plat" restore

if [[ "$plat" == android ]]; then
  bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
else
  env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL \
    bash "$ci_dir/native.sh" build "$plat"
fi

bash "$ci_dir/native.sh" publish "$plat"
url=$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")
label="$plat"; if [[ "$IS_PR" == true ]]; then label="$plat (PR #$PR_NUMBER)"; fi
printf '[Install %s](%s)\n' "$label" "$url" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
pid_env="" pid_seed="" rc_env=0 rc_seed=0
(source "$ci_dir/convex-env.sh" && convex_env set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json") &
pid_env=$!
if [[ "$IS_PR" != true && "$IS_GAME" != true && "$plat" != windows ]]; then
  bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" seed "$plat" &
  pid_seed=$!
fi
wait "$pid_env" || rc_env=$?
if [[ -n "$pid_seed" ]]; then wait "$pid_seed" || rc_seed=$?; fi
if (( rc_env != 0 )); then exit "$rc_env"; fi
if (( rc_seed != 0 )); then exit "$rc_seed"; fi

report_platform '' done
report_pr_result ok "$url"
