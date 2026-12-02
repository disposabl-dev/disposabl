#!/usr/bin/env bash
# Single-runner orchestrator for all enabled Disposabl platforms (web/api/mcp + android/ios/macos/linux/windows).
# Runs web (Convex deploy + static hosting) and all enabled native platforms concurrently on ONE Ubuntu runner:
#   1. OTA / fingerprint check first: JS/contract-only edits push signed OTAs in ~6-10s (android/ios/macos/linux); unchanged windows commits skip in ~2s.
#   2. Fast R2 production repack (~30s): native/first builds repack from production store=A SuperBases (android/ios/macos), publish, and seed OTA seq 0.
#   3. Automatic warm-cache build fallback (exit 3): linux, windows (xwin+lld-link+fxc), and custom Rust/Swift/Kotlin/GPU/Widgets compile with warm caches.
set -euo pipefail

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}
cd "$root"

: "${RUNNER_TEMP:?}"
WEB=${WEB:?}
NATIVE_JSON=${NATIVE_JSON:-'[]'}
EVENT_NAME=${GITHUB_EVENT_NAME:?}
STATUS_DIR="$RUNNER_TEMP/deploy-status"
mkdir -p "$STATUS_DIR"

report_platform() {
  local plat=$1 url=${2:-} status=$3 mode=${4:-build}
  [[ "$EVENT_NAME" == push ]] || return 0
  if [[ "$status" == done ]]; then
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode"
    echo "done" > "$STATUS_DIR/$plat.reported"
  else
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode" || true
    if [[ "$status" == error ]]; then echo "error" > "$STATUS_DIR/$plat.reported"; fi
  fi
  return 0
}

wait_for_start_reports() {
  local pid
  [[ -n "$pid_web_start" ]] && wait "$pid_web_start" || true
  for pid in ${pids_native_start[@]+"${pids_native_start[@]}"}; do
    wait "$pid" || true
  done
  pid_web_start=""
  pids_native_start=()
}

finalize_unreported_errors() {
  wait_for_start_reports
  for plat in web ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    [[ -f "$STATUS_DIR/$plat.reported" ]] && continue
    if [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 && "${DEFERRED_FALLBACKS_READY:-0}" == 1 && "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || true)" == fallback ]]; then
      continue
    fi
    local mode="" site=""
    if [[ -f "$STATUS_DIR/$plat-plan.out" && "$(kv mode "$STATUS_DIR/$plat-plan.out")" == update ]]; then
      mode=update
    elif [[ -f "$STATUS_DIR/$plat.started" ]]; then
      mode=$(cat "$STATUS_DIR/$plat.started" 2>/dev/null || echo build)
    fi
    [[ -n "$mode" ]] || continue
    [[ "$plat" == web ]] && site=$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)
    report_platform "$plat" "$site" error "$mode"
  done
}
NATIVE_PLATFORMS=()
DEFERRED_FALLBACKS_READY=0
pid_web_start="" pids_native_start=()
trap finalize_unreported_errors EXIT

kv() { awk -F= -v k="$1" '$1==k {print substr($0, length(k)+2)}' "$2" | tail -n 1 || true; }
load_env() {
  local line k v
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" == *=* ]] || continue
    k=${line%%=*} v=${line#*=}
    export "$k=$v"
  done < "$1"
}

publish_and_seed() {
  local plat=$1 upper url label pid_env="" pid_seed="" rc_env=0 rc_seed=0
  bash "$ci_dir/native.sh" publish "$plat"
  url=$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")
  printf '%s\n' "$url" > "$STATUS_DIR/$plat.url"
  label="$plat"; if [[ "$IS_PR" == true ]]; then label="$plat (PR #$PR_NUMBER)"; fi
  printf '[Install %s](%s)\n' "$label" "$url" >> "$STATUS_DIR/summary-$plat.md"
  upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
  (source "$ci_dir/convex-env.sh" && convex_env set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json") &
  pid_env=$!
  if [[ "$IS_PR" != true && "$IS_GAME" != true && "$plat" != windows ]]; then
    bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" seed "$plat" &
    pid_seed=$!
  fi
  wait "$pid_env" || rc_env=$?
  if [[ -n "$pid_seed" ]]; then
    wait "$pid_seed" || rc_seed=$?
  fi
  if (( rc_env != 0 )); then return "$rc_env"; fi
  if (( rc_seed != 0 )); then return "$rc_seed"; fi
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

mapfile -t NATIVE_PLATFORMS < <(jq -r '.[]' <<< "$NATIVE_JSON")
IS_PR=false;      [[ "$EVENT_NAME" == pull_request ]] && IS_PR=true
IS_GAME=false;    [[ -f "$root/apps/apps/app.json" ]] && jq -e '.game != null' "$root/apps/apps/app.json" >/dev/null 2>&1 && IS_GAME=true
export EXACT_GAME_APP=$([[ "$IS_GAME" == true ]] && echo 1 || echo 0)
RUN_WEB=false;    [[ "$EVENT_NAME" == push || "$WEB" == true || ( "$IS_PR" == true && "${PREVIEW_BUILD_ONLY:-false}" != true && ${#NATIVE_PLATFORMS[@]} -gt 0 ) ]] && RUN_WEB=true
RUN_NATIVE=false; [[ "${PREVIEW_BUILD_ONLY:-false}" != true && ${#NATIVE_PLATFORMS[@]} -gt 0 && ( "$EVENT_NAME" == push || "$IS_PR" == true ) ]] && RUN_NATIVE=true

# 1. Pull compact R2 kit + backend deps/Convex origins + appdrop CLI + building notice ALL IN PARALLEL (~5s)
pid_appdrop="" pid_pr_start="" pid_be_origins="" ORIGINS_ENV=""
if [[ "$RUN_NATIVE" == true ]] && printf '%s\n' ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"} | grep -Eqx 'android|ios|macos'; then
  (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 &
  pid_appdrop=$!
fi
if [[ "$EVENT_NAME" == push && "$RUN_WEB" == true && "$WEB" == true ]]; then
  echo "build" > "$STATUS_DIR/web.started"
  report_platform web '' building build &
  pid_web_start=$!
elif [[ "$IS_PR" == true && "${REPORT_PR:-false}" == true && -n "${REPORT_ORIGIN:-}" ]]; then
  NATIVE_PLATFORMS="$NATIVE_JSON" bash "$ci_dir/report-pr.sh" >/dev/null 2>&1 &
  pid_pr_start=$!
fi
if [[ "$EVENT_NAME" == push && "$RUN_NATIVE" == true ]]; then
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    echo "build" > "$STATUS_DIR/$plat.started"
    report_platform "$plat" '' building build &
    pids_native_start+=("$!")
  done
fi
if [[ "${PREVIEW_BUILD_ONLY:-false}" != true && ( "$RUN_WEB" == true || "$RUN_NATIVE" == true ) ]]; then
  if [[ "$RUN_NATIVE" == true ]]; then
    ORIGINS_ENV=$(mktemp "$RUNNER_TEMP/origins.XXXXXX"); chmod 600 "$ORIGINS_ENV"
    (cd "$root/packages/backend" && bun install --frozen-lockfile --silent && EXACT_BACKEND_DEPS_READY=1 GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins) &
    pid_be_origins=$!
  else
    (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) &
    pid_be_origins=$!
  fi
fi

KIT_READY=false
if [[ "${EXACT_FAST_REPACK:-1}" == "1" ]]; then
  targets=()
  [[ "$WEB" == true ]] && targets+=(web)
  [[ "$RUN_NATIVE" == true ]] && targets+=(${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"})
  if (( ${#targets[@]} > 0 )); then
    if bash "$ci_dir/r2-kit.sh" "$(IFS=,; echo "${targets[*]}")"; then
      source "${RUNNER_TEMP}/exact-r2-kit/env.sh"
      KIT_READY=true
    else
      echo "::notice::Fast R2 kit unavailable; falling back to setup.sh"
    fi
  fi
fi
[[ -n "$pid_appdrop" ]] && wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]] && \
  export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" || true
wait_for_start_reports
[[ -n "$pid_pr_start" ]] && wait "$pid_pr_start" || true

ensure_fallback_cache_meta() {
  [[ -n "${EXACT_CACHE_TAGS:-}" && -n "${FALLBACK_EXACT_REF:-}" ]] && return 0
  local meta
  meta=$(gh api --paginate --slurp "repos/disposabl-dev/create-disposabl-app/releases?per_page=100" |
    jq -f "$ci_dir/cache-sets.jq" | jq -er 'first // error("No four-platform Exact cache has passed refresh")')
  export FALLBACK_EXACT_REF=$(jq -er '.exact' <<< "$meta")
  export EXACT_CACHE_TAGS=$(jq -er '.tags | tojson' <<< "$meta")
}

if [[ "$KIT_READY" != true && ( "$WEB" == true || "$RUN_NATIVE" == true ) ]]; then
  ensure_fallback_cache_meta
  FB_WEB_ENV="$RUNNER_TEMP/web-fb.env"; : > "$FB_WEB_ENV"
  EXACT_REF="$FALLBACK_EXACT_REF" GITHUB_ENV="$FB_WEB_ENV" bash "$ci_dir/setup.sh" web all
  load_env "$FB_WEB_ENV"
  export EXACT_OTA_TOOLS_READY=1
fi

# 2. Finish app deps + Convex origins + Apple compat patches once before fan-out
pid_app=""
if [[ "$WEB" == true || "$RUN_NATIVE" == true ]]; then
  [[ -n "${EXACT:-}" ]] && { mkdir -p "$root/apps/apps/.exact"; ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"; }
  (cd "$root/apps/apps" && bun install --frozen-lockfile --silent) & pid_app=$!
fi
if [[ -n "$pid_be_origins" ]]; then
  wait "$pid_be_origins"
  export EXACT_BACKEND_DEPS_READY=1
fi
if [[ -n "$pid_app" ]]; then
  wait "$pid_app"
  export EXACT_APP_DEPS_READY=1
fi

if [[ "$RUN_NATIVE" == true ]]; then
  if [[ -n "$ORIGINS_ENV" && -f "$ORIGINS_ENV" ]]; then
    load_env "$ORIGINS_ENV"
    rm -f "$ORIGINS_ENV"
  fi
  if [[ -n "${CONVEX_SELF_HOSTED_URL:-}" ]]; then unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT; fi
  if [[ "$IS_PR" == true ]] && printf '%s\n' ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"} | grep -qx android; then
    ensure_pr_android_signing
  fi
  # Patch Apple SDK compatibility & generated Swift batch once upfront so parallel iOS/macOS subshells never race
  if [[ " ${NATIVE_PLATFORMS[*]:-} " == *" ios "* || " ${NATIVE_PLATFORMS[*]:-} " == *" macos "* ]]; then
    python3 "$ci_dir/apple-linux-compat.py" "$EXACT" ios
    python3 "$ci_dir/apple-linux-compat.py" "$EXACT" macos
    [[ -f "$EXACT/kernel/build/apple-batch.mjs" ]] && bun --no-env-file "$EXACT/kernel/build/apple-batch.mjs"
    export EXACT_APPLE_COMPAT_READY=1
  fi
fi

# 3. Fan out web AND all enabled native platforms concurrently (each native platform gets an isolated git worktree)
pids=() names=()

if [[ "$RUN_WEB" == true ]]; then
  (
    set -euo pipefail
    WEB_OUT="$RUNNER_TEMP/web-outputs.env"; : > "$WEB_OUT"
    rc=0
    GITHUB_OUTPUT="$WEB_OUT" bash "$ci_dir/web.sh" || rc=$?
    site=$(kv site "$WEB_OUT"); url=$(kv url "$WEB_OUT")
    printf '%s\n' "$site" > "$STATUS_DIR/web.site"
    printf '%s\n' "$url" > "$STATUS_DIR/web.url"
    if (( rc == 0 )); then
      [[ "$WEB" == true ]] && report_platform web "$site" done build
      echo "ok" > "$STATUS_DIR/web.result"
    else
      [[ "$WEB" == true ]] && report_platform web "$site" error build
      echo "fail" > "$STATUS_DIR/web.result"
      exit "$rc"
    fi
  ) >"$STATUS_DIR/web.log" 2>&1 &
  pids+=("$!"); names+=("web")
fi

if [[ "$RUN_NATIVE" == true ]]; then
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    wt="$RUNNER_TEMP/wt-$plat"
    git worktree add --quiet --detach "$wt" HEAD
    ln -sfn "$root/apps/apps/node_modules" "$wt/apps/apps/node_modules"
    mkdir -p "$wt/apps/apps/.exact"
    ln -sfn "$EXACT" "$wt/apps/apps/.exact/checkout"
    (
      set -euo pipefail
      export PLATFORM="$plat" CARGO_TARGET_DIR="$RUNNER_TEMP/target-$plat"
      cd "$wt/apps/apps"

      if [[ "$IS_GAME" == true ]]; then
        # Games take no OTA updates and cannot repack from non-game SuperBases; go straight to full native build.
        if [[ "$IS_PR" == true ]]; then
          prepare_pr_manifest
        elif [[ "$plat" == windows ]]; then
          PLAN_OUT="$STATUS_DIR/$plat-plan.out"; PLAN_ENV="$STATUS_DIR/$plat-plan.env"
          : > "$PLAN_OUT"; : > "$PLAN_ENV"
          GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
            bun --no-env-file "$ci_dir/windows-deploy.mjs" plan
          need_native=$(kv native "$PLAN_OUT")
          if [[ "$need_native" != true ]]; then
            report_platform "$plat" '' done build
            echo "ok" > "$STATUS_DIR/$plat.result"
            exit 0
          fi
          load_env "$PLAN_ENV"
        else
          PLAN_ENV="$STATUS_DIR/$plat-plan.env"
          export EXACT_UPDATE_TRUST=production EXACT_GAME_APP=1
          export EXACT_VERSION=$(jq -er '.version // "0.1.0"' app.json)
          printf 'EXACT_UPDATE_TRUST=%s\nEXACT_VERSION=%s\nEXACT_GAME_APP=1\n' \
            "$EXACT_UPDATE_TRUST" "$EXACT_VERSION" > "$PLAN_ENV"
        fi
        if jq -e '(.deploy.store // {}) | to_entries | any(.value != "0")' app.json >/dev/null 2>&1; then
          jq '.deploy.store |= with_entries(.value = "0")' app.json > app.json.tmp && mv app.json.tmp app.json
        fi
        echo "build" > "$STATUS_DIR/$plat.started"
        echo "$plat: game app skips repack; queued for full native build"
        echo "fallback" > "$STATUS_DIR/$plat.result"
        exit 0
      fi

      if [[ "$IS_PR" == true ]]; then
        # PR preview: side-by-side bundle ID & display name pointing at this PR's Convex preview env
        prepare_pr_manifest
      else
        # Step A: Check/publish signed OTA update first (~5-10s when only contract/TS/strings changed;
        # Windows has no Exact OTA store yet, so check its deterministic source fingerprint instead)
        PLAN_OUT="$STATUS_DIR/$plat-plan.out"; PLAN_ENV="$STATUS_DIR/$plat-plan.env"
        : > "$PLAN_OUT"; : > "$PLAN_ENV"
        if [[ "$plat" == windows ]]; then
          GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
            bun --no-env-file "$ci_dir/windows-deploy.mjs" plan
        else
          # Ensure prebuilt macOS desktop signing xcframework is present during OTA planning so
          # binaryInputs matches the production build receipt (avoiding spurious macOS rebuilds).
          if [[ "$plat" == macos && -f macos/modules/DesktopIosInstaller.swift && ! -d macos/modules/DesktopSigningEngine.xcframework && -n "${GH_TOKEN:-}" && -n "${GITHUB_REPOSITORY:-}" ]]; then
            xcfw_dl=$(mktemp -d "$RUNNER_TEMP/xcfw-plan.XXXXXX")
            if gh release download desktop-signing-engine-v1 -p DesktopSigningEngine.xcframework.tar.gz -D "$xcfw_dl" -R "$GITHUB_REPOSITORY" --clobber >/dev/null 2>&1; then
              tar -xzf "$xcfw_dl/DesktopSigningEngine.xcframework.tar.gz" -C macos/modules
            fi
            rm -rf "$xcfw_dl"
          fi
          GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
            bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"
        fi
        need_native=$(kv native "$PLAN_OUT")
        mode=$(kv mode "$PLAN_OUT")

        if [[ "$need_native" != true ]]; then
          if [[ "$mode" == update ]]; then
            echo "update" > "$STATUS_DIR/$plat.started"
            report_platform "$plat" '' done update
          else
            report_platform "$plat" '' done build
          fi
          echo "ok" > "$STATUS_DIR/$plat.result"
          exit 0
        fi
        load_env "$PLAN_ENV"
      fi

      # Step B: Native build needed -> run fast R2 repack
      echo "build" > "$STATUS_DIR/$plat.started"

      if [[ "$KIT_READY" == true ]]; then
        rc=0
        if [[ "$plat" == android ]]; then
          bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" repack "$plat" || rc=$?
        else
          env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL \
            bash "$ci_dir/native.sh" repack "$plat" || rc=$?
        fi
        if (( rc == 0 )); then
          publish_and_seed "$plat"
          report_platform "$plat" '' done build
          echo "ok" > "$STATUS_DIR/$plat.result"
          exit 0
        elif (( rc == 3 )); then
          echo "fallback" > "$STATUS_DIR/$plat.result"
          exit 0
        else
          report_platform "$plat" '' error build
          echo "fail" > "$STATUS_DIR/$plat.result"
          exit "$rc"
        fi
      else
        echo "fallback" > "$STATUS_DIR/$plat.result"
      fi
    ) >"$STATUS_DIR/$plat.log" 2>&1 &
    pids+=("$!"); names+=("$plat")
  done
fi

overall_rc=0
if (( ${#pids[@]} > 0 )); then
  for i in "${!pids[@]}"; do
    name=${names[$i]}; rc=0
    wait "${pids[$i]}" || rc=$?
    echo "::group::Platform: $name (exit $rc)"
    cat "$STATUS_DIR/$name.log" || true
    echo "::endgroup::"
    if (( rc != 0 )); then overall_rc=1; fi
  done
fi

# 4. Full-build fallback ONLY for native platforms that exited 3 (custom Rust/Swift/Kotlin/GPU/Widgets/Games).
# When EXACT_DEFER_FALLBACKS=1 (GitHub Actions deploy.yml), defer fallbacks to parallel per-platform matrix runners.
fallback_platforms_json='[]'
fallback_plans_json='{}'
if [[ "$RUN_NATIVE" == true ]]; then
  fallback_plats=()
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    [[ "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || true)" == fallback ]] && fallback_plats+=("$plat")
  done
  if (( ${#fallback_plats[@]} > 0 )) && [[ "${EXACT_DEFER_FALLBACKS:-0}" == 1 ]]; then
    if (( overall_rc == 0 )); then
      ensure_fallback_cache_meta
      fallback_platforms_json=$(printf '%s\n' "${fallback_plats[@]}" | jq -R . | jq -cs .)
      for plat in "${fallback_plats[@]}"; do
        plan_env="$STATUS_DIR/$plat-plan.env"
        ch=""; ver=""; trust="production"; genesis=""; win_fp=""
        if [[ -f "$plan_env" ]]; then
          ch=$(kv EXACT_UPDATE_CHANNEL "$plan_env")
          ver=$(kv EXACT_VERSION "$plan_env")
          trust=$(kv EXACT_UPDATE_TRUST "$plan_env"); trust=${trust:-production}
          genesis=$(kv EXACT_UPDATE_GENESIS "$plan_env")
          win_fp=$(kv EXACT_WINDOWS_FINGERPRINT "$plan_env")
        fi
        fallback_plans_json=$(jq -cn \
          --argjson acc "$fallback_plans_json" \
          --arg p "$plat" \
          --arg channel "$ch" \
          --arg version "$ver" \
          --arg trust "$trust" \
          --arg genesis "$genesis" \
          --arg windowsFingerprint "$win_fp" \
          --arg game "$IS_GAME" \
          '$acc + {($p): {channel: $channel, version: $version, trust: $trust, genesis: $genesis, windowsFingerprint: $windowsFingerprint, game: ($game == "true")}}')
        echo "::notice::Deferring full native build for $plat to a dedicated parallel runner."
      done
      DEFERRED_FALLBACKS_READY=1
    else
      echo "::warning::Skipping deferred fallback fan-out because the primary deploy job failed."
    fi
  elif (( ${#fallback_plats[@]} > 0 )); then
    # Reclaim runner disk before sequential full builds so multi-platform fallbacks never exhaust /.
    # Keep exact-r2-kit/tools for updates.mjs seed while dropping multi-GB SuperBase/SDK/target copies.
    if [[ -d "$RUNNER_TEMP/exact-r2-kit" ]]; then
      rm -rf "$RUNNER_TEMP/exact-r2-kit/bases" "$RUNNER_TEMP/exact-r2-kit/apple" "$RUNNER_TEMP/exact-r2-kit/sdk" "$RUNNER_TEMP/exact-r2-kit/target" 2>/dev/null || true
    fi
    if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
      free_dirs=(/usr/share/dotnet /opt/ghc /usr/local/share/boost)
      if [[ " ${fallback_plats[*]} " != *" android "* ]]; then
        free_dirs+=(/usr/local/lib/android)
      fi
      sudo rm -rf "${free_dirs[@]}" 2>/dev/null || true
      df -h / "$RUNNER_TEMP" || true
    fi
    fb_total=${#fallback_plats[@]}
    fb_idx=0
    for plat in ${fallback_plats[@]+"${fallback_plats[@]}"}; do
      fb_idx=$((fb_idx + 1))
      echo "::notice::Platform $plat requires full native compilation; running automatic fallback."
      echo "::group::Fallback full build: $plat"
      rc=0
      set +e
      (
        set -euo pipefail
        ensure_fallback_cache_meta
        # Strip R2 kit env vars (especially EXACT_APPLE_ROOT) so fallback builds match cache-build.sh paths & Cargo fingerprints.
        unset HERMES_LEAN_SYS_DIR EXACT_REPACK_NO_RUST EXACT_APPLE_COMPAT_READY EXACT_APPLE_ROOT EXACT_R2_KIT
        if [[ -n "${RUNNER_TEMP:-}" ]]; then
          PATH="${PATH//${RUNNER_TEMP}\/exact-r2-kit\/apple\/bin:/}"
          export PATH
        fi
        export PLATFORM="$plat" EXACT_REF="$FALLBACK_EXACT_REF"
        FB_ENV="$RUNNER_TEMP/fb-$plat.env"; : > "$FB_ENV"
        GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout
        load_env "$FB_ENV"
        export CARGO_TARGET_DIR="$HOME/.cache/exact-native/cargo"
        # Clear Exact's per-worktree crate-ownership marker before each sequential fallback platform build.
        rm -rf "$CARGO_TARGET_DIR/.exact-crates"
        wt="$RUNNER_TEMP/wt-$plat"
        if [[ -f "$STATUS_DIR/$plat-plan.env" ]]; then
          load_env "$STATUS_DIR/$plat-plan.env"
        else
          export EXACT_UPDATE_TRUST=production
          if [[ "$IS_GAME" != true ]]; then export EXACT_UPDATE_GENESIS=1; fi
          export EXACT_VERSION=$(jq -er '.version // "0.1.0"' "$wt/apps/apps/app.json")
        fi
        ln -sfn "$EXACT" "$wt/apps/apps/.exact/checkout"
        cd "$wt/apps/apps"
        case "$plat" in
          android) plat_triple=aarch64-linux-android ;;
          ios) plat_triple=aarch64-apple-ios ;;
          macos) plat_triple=aarch64-apple-darwin ;;
          linux) plat_triple=x86_64-unknown-linux-gnu ;;
          windows) plat_triple=x86_64-pc-windows-msvc ;;
        esac
        warm_marker="$CARGO_TARGET_DIR/.disposabl-warm-$plat-$EXACT_REF"
        if [[ -f "$warm_marker" && -d "$CARGO_TARGET_DIR/$plat_triple/release/deps" ]]; then
          echo "::notice::Using warm repo native cache for $plat ($EXACT_REF)"
          bash "$ci_dir/native.sh" prepare "$plat"
        else
          bash "$ci_dir/native.sh" prepare "$plat" restore
        fi
        if [[ "$plat" == android ]]; then
          bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
        else
          env -u CONVEX_DEPLOY_KEY -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL \
            bash "$ci_dir/native.sh" build "$plat"
        fi
        publish_and_seed "$plat"
        mkdir -p "$CARGO_TARGET_DIR"
        touch "$CARGO_TARGET_DIR/.disposabl-warm-$plat-$EXACT_REF"
      )
      rc=$?
      set -e
      echo "::endgroup::"
      # Reclaim per-platform worktree/artifacts; only purge target dir if another fallback platform follows,
      # so actions/cache can persist the final platform's warm Cargo target for fast future deploys.
      git -C "$root" worktree remove --force "$RUNNER_TEMP/wt-$plat" 2>/dev/null || rm -rf "$RUNNER_TEMP/wt-$plat" || true
      rm -rf "$RUNNER_TEMP/$plat-artifacts" || true
      rm -rf "$HOME/.cache/exact-windows/wineprefix" 2>/dev/null || true
      find "$HOME/.cache/exact-native/cargo" -maxdepth 3 -type d -name incremental -exec rm -rf {} + 2>/dev/null || true
      if (( fb_idx < fb_total )); then
        case "$plat" in
          macos) rm -rf "$HOME/.cache/exact-native/cargo/aarch64-apple-darwin" "$HOME/.cache/exact-native/cargo/apple-modules" "$RUNNER_TEMP/exact-apple/macos" "$HOME/.cache/exact-native/cargo/.disposabl-warm-macos-"* 2>/dev/null || true ;;
          ios) rm -rf "$HOME/.cache/exact-native/cargo/aarch64-apple-ios" "$HOME/.cache/exact-native/cargo/apple-modules" "$RUNNER_TEMP/exact-apple/ios" "$HOME/.cache/exact-native/cargo/.disposabl-warm-ios-"* 2>/dev/null || true ;;
          linux) rm -rf "$HOME/.cache/exact-native/cargo/x86_64-unknown-linux-gnu" "$HOME/.cache/exact-native/cargo/.disposabl-warm-linux-"* 2>/dev/null || true ;;
          windows) rm -rf "$HOME/.cache/exact-native/cargo/x86_64-pc-windows-msvc" "$HOME/.cache/exact-windows" "$HOME/.cache/exact-native/cargo/.disposabl-warm-windows-"* 2>/dev/null || true ;;
        esac
      fi
      if (( rc == 0 )); then
        report_platform "$plat" '' done build
        echo "ok" > "$STATUS_DIR/$plat.result"
      else
        report_platform "$plat" '' error build
        echo "fail" > "$STATUS_DIR/$plat.result"
        overall_rc=1
      fi
    done
  fi
fi

for f in "$STATUS_DIR"/summary-*.md; do if [[ -f "$f" ]]; then cat "$f" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; fi; done
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  native_results='{}'
  for plat in ${NATIVE_PLATFORMS[@]+"${NATIVE_PLATFORMS[@]}"}; do
    native_results=$(jq -cn --argjson acc "$native_results" --arg p "$plat" \
      --arg r "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || echo skipped)" \
      --arg u "$(cat "$STATUS_DIR/$plat.url" 2>/dev/null || true)" \
      '$acc + {($p): {result: $r, url: $u}}')
  done
  printf 'web_site=%s\nweb_url=%s\nweb_result=%s\nnative_results=%s\nexact_ref=%s\nfallback_platforms=%s\nfallback_plans=%s\nfallback_exact_ref=%s\nfallback_cache_tags=%s\nconvex_origin=%s\nconvex_site_origin=%s\n' \
    "$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)" \
    "$(cat "$STATUS_DIR/web.url" 2>/dev/null || true)" \
    "$(cat "$STATUS_DIR/web.result" 2>/dev/null || echo skipped)" \
    "$native_results" \
    "${EXACT_REF:-${FALLBACK_EXACT_REF:-}}" \
    "$fallback_platforms_json" \
    "$fallback_plans_json" \
    "${FALLBACK_EXACT_REF:-}" \
    "${EXACT_CACHE_TAGS:-}" \
    "${CONVEX_ORIGIN:-}" \
    "${CONVEX_SITE_ORIGIN:-}" >> "$GITHUB_OUTPUT"
fi

exit "$overall_rc"
