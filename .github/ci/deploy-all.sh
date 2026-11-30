#!/usr/bin/env bash
# Single-runner orchestrator for all enabled Disposabl platforms (web/api/mcp + android/ios/macos).
# Runs web (Convex deploy + static hosting) and all enabled native platforms concurrently on ONE runner:
#   1. OTA first (updates.mjs plan): JS/contract-only edits push signed OTAs in ~6-10s (no binary rebuild, no build-number bump).
#   2. Fast R2 production repack (~30s): native/first builds repack from production store=A SuperBases, publish to AppDrop, and seed OTA seq 0.
#   3. Automatic full-build fallback (exit 3): custom Rust/Swift/Kotlin/GPU/Widgets compile in full and seed OTA seq 0.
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

finalize_unreported_errors() {
  for plat in web "${NATIVE_PLATFORMS[@]}"; do
    [[ -f "$STATUS_DIR/$plat.reported" ]] && continue
    local mode="" site=""
    if [[ -f "$STATUS_DIR/$plat.started" ]]; then
      mode=$(cat "$STATUS_DIR/$plat.started" 2>/dev/null || echo build)
    elif [[ -f "$STATUS_DIR/$plat-plan.out" && "$(kv mode "$STATUS_DIR/$plat-plan.out")" == update ]]; then
      mode=update
    fi
    [[ -n "$mode" ]] || continue
    [[ "$plat" == web ]] && site=$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)
    report_platform "$plat" "$site" error "$mode"
  done
}
NATIVE_PLATFORMS=()
trap finalize_unreported_errors EXIT

kv() { awk -F= -v k="$1" '$1==k {print substr($0, length(k)+2)}' "$2" | tail -n 1 || true; }

publish_and_seed() {
  local plat=$1 upper
  bash "$ci_dir/native.sh" publish "$plat"
  upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
  (source "$ci_dir/convex-env.sh" && convex_env set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json")
  printf '[Install %s](%s)\n' "$plat" "$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")" >> "$STATUS_DIR/summary-$plat.md"
  bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" seed "$plat"
}

mapfile -t NATIVE_PLATFORMS < <(jq -r '.[]' <<< "$NATIVE_JSON")
RUN_WEB=false;    [[ "$EVENT_NAME" == push || "$WEB" == true ]] && RUN_WEB=true
RUN_NATIVE=false; [[ "$EVENT_NAME" == push && ${#NATIVE_PLATFORMS[@]} -gt 0 ]] && RUN_NATIVE=true

# 1. Pull compact R2 kit + pre-install appdrop CLI + notify web building in parallel (~6s)
pid_appdrop="" pid_web_start=""
if [[ "$RUN_NATIVE" == true ]]; then
  (mkdir -p "$RUNNER_TEMP/appdrop-cli" && cd "$RUNNER_TEMP/appdrop-cli" && bun add --silent appdrop@0.12.0) >/dev/null 2>&1 &
  pid_appdrop=$!
fi
if [[ "$EVENT_NAME" == push && "$RUN_WEB" == true && "$WEB" == true ]]; then
  echo "build" > "$STATUS_DIR/web.started"
  report_platform web '' building build &
  pid_web_start=$!
fi

KIT_READY=false
if [[ "${EXACT_FAST_REPACK:-1}" == "1" ]]; then
  targets=()
  [[ "$WEB" == true ]] && targets+=(web)
  [[ "$RUN_NATIVE" == true ]] && targets+=("${NATIVE_PLATFORMS[@]}")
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
[[ -n "$pid_web_start" ]] && wait "$pid_web_start" || true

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
  set -a && source "$FB_WEB_ENV" && set +a
  export EXACT_OTA_TOOLS_READY=1
fi

# 2. Install deps ONCE + resolve Convex origins + apply Apple compat patches once before fan-out
if [[ "$RUN_WEB" == true || "$RUN_NATIVE" == true ]]; then
  pid_be="" pid_app=""
  [[ "${PREVIEW_BUILD_ONLY:-false}" != true ]] && { (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) & pid_be=$!; }
  if [[ "$WEB" == true || "$RUN_NATIVE" == true ]]; then
    [[ -n "${EXACT:-}" ]] && { mkdir -p "$root/apps/apps/.exact"; ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"; }
    (cd "$root/apps/apps" && bun install --frozen-lockfile --silent) & pid_app=$!
  fi
  [[ -n "$pid_be" ]] && wait "$pid_be"
  [[ -n "$pid_app" ]] && wait "$pid_app"
fi

if [[ "$RUN_NATIVE" == true ]]; then
  ORIGINS_ENV="$RUNNER_TEMP/origins.env"; : > "$ORIGINS_ENV"
  GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins
  set -a && source "$ORIGINS_ENV" && set +a
  # Patch Apple SDK compatibility & generated Swift batch once upfront so parallel iOS/macOS subshells never race
  python3 "$ci_dir/apple-linux-compat.py" "$EXACT" ios
  python3 "$ci_dir/apple-linux-compat.py" "$EXACT" macos
  [[ -f "$EXACT/kernel/build/apple-batch.mjs" ]] && bun --no-env-file "$EXACT/kernel/build/apple-batch.mjs"
  export EXACT_APPLE_COMPAT_READY=1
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
  for plat in "${NATIVE_PLATFORMS[@]}"; do
    wt="$RUNNER_TEMP/wt-$plat"
    git worktree add --quiet --detach "$wt" HEAD
    ln -sfn "$root/apps/apps/node_modules" "$wt/apps/apps/node_modules"
    mkdir -p "$wt/apps/apps/.exact"
    ln -sfn "$EXACT" "$wt/apps/apps/.exact/checkout"
    (
      set -euo pipefail
      export PLATFORM="$plat" CARGO_TARGET_DIR="$RUNNER_TEMP/target-$plat"
      cd "$wt/apps/apps"

      # Step A: Check/publish signed OTA update first (~5-10s when only contract/TS/strings changed)
      PLAN_OUT="$STATUS_DIR/$plat-plan.out"; PLAN_ENV="$STATUS_DIR/$plat-plan.env"
      : > "$PLAN_OUT"; : > "$PLAN_ENV"
      GITHUB_OUTPUT="$PLAN_OUT" GITHUB_ENV="$PLAN_ENV" \
        bash "$ci_dir/with-signing.sh" EXACT_UPDATE_SEED bun --no-env-file "$ci_dir/updates.mjs" plan "$plat"
      need_native=$(kv native "$PLAN_OUT")
      mode=$(kv mode "$PLAN_OUT")

      if [[ "$need_native" != true ]]; then
        if [[ "$mode" == update ]]; then
          echo "update" > "$STATUS_DIR/$plat.started"
          report_platform "$plat" '' done update
        fi
        echo "ok" > "$STATUS_DIR/$plat.result"
        exit 0
      fi

      # Step B: Native build needed -> source production OTA channel/genesis env and run fast R2 repack
      set -a && source "$PLAN_ENV" && set +a
      echo "build" > "$STATUS_DIR/$plat.started"
      report_platform "$plat" '' building build

      if [[ "$KIT_READY" == true ]]; then
        rc=0
        if [[ "$plat" == android ]]; then
          bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" repack "$plat" || rc=$?
        else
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
for i in "${!pids[@]}"; do
  name=${names[$i]}; rc=0
  wait "${pids[$i]}" || rc=$?
  echo "::group::Platform: $name (exit $rc)"
  cat "$STATUS_DIR/$name.log" || true
  echo "::endgroup::"
  if (( rc != 0 )); then overall_rc=1; fi
done

# 4. Sequential full-build fallback ONLY for native platforms that exited 3 (custom Rust/Swift/Kotlin/GPU/Widgets)
if [[ "$RUN_NATIVE" == true ]]; then
  for plat in "${NATIVE_PLATFORMS[@]}"; do
    [[ "$(cat "$STATUS_DIR/$plat.result" 2>/dev/null || true)" == fallback ]] || continue
    echo "::notice::Platform $plat requires full native compilation; running automatic fallback."
    echo "::group::Fallback full build: $plat"
    rc=0
    (
      set -euo pipefail
      ensure_fallback_cache_meta
      unset HERMES_LEAN_SYS_DIR EXACT_REPACK_NO_RUST
      export PLATFORM="$plat" EXACT_REF="$FALLBACK_EXACT_REF"
      FB_ENV="$RUNNER_TEMP/fb-$plat.env"; : > "$FB_ENV"
      GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout
      set -a && source "$FB_ENV" && source "$STATUS_DIR/$plat-plan.env" && set +a
      wt="$RUNNER_TEMP/wt-$plat"
      ln -sfn "$EXACT" "$wt/apps/apps/.exact/checkout"
      cd "$wt/apps/apps"
      bash "$ci_dir/native.sh" prepare "$plat" restore
      if [[ "$plat" == android ]]; then
        bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
      else
        bash "$ci_dir/native.sh" build "$plat"
      fi
      publish_and_seed "$plat"
    ) || rc=$?
    echo "::endgroup::"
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

for f in "$STATUS_DIR"/summary-*.md; do if [[ -f "$f" ]]; then cat "$f" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"; fi; done
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'web_site=%s\nweb_url=%s\nweb_result=%s\n' \
    "$(cat "$STATUS_DIR/web.site" 2>/dev/null || true)" \
    "$(cat "$STATUS_DIR/web.url" 2>/dev/null || true)" \
    "$(cat "$STATUS_DIR/web.result" 2>/dev/null || echo skipped)" >> "$GITHUB_OUTPUT"
fi

exit "$overall_rc"
