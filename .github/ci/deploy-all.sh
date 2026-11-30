#!/usr/bin/env bash
# Single-runner orchestrator for all enabled Disposabl platforms (web/api/mcp + android/ios/macos + plugins).
# Runs web (Convex deploy + static hosting) and all native repacks concurrently on ONE ubuntu-24.04 runner,
# with automatic exit-code-3 fallback to full native builds when an app needs custom Rust/Swift/Kotlin/GPU/Widgets.
set -euo pipefail

ci_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=${GITHUB_WORKSPACE:-$(cd "$ci_dir/../.." && pwd)}
cd "$root"

: "${RUNNER_TEMP:?}"
WEB=${WEB:?}
NATIVE_JSON=${NATIVE_JSON:-'[]'}
PLUGINS_JSON=${PLUGINS_JSON:-'[]'}
EVENT_NAME=${GITHUB_EVENT_NAME:?}

mkdir -p "$RUNNER_TEMP/deploy-status"

report_platform() {
  local plat=$1 url=${2:-} status=$3 mode=${4:-build}
  [[ "$EVENT_NAME" == push ]] || return 0
  if [[ "$status" == done ]]; then
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode"
    echo "done" > "$RUNNER_TEMP/deploy-status/$plat.reported"
  else
    bun --no-env-file "$ci_dir/report-publish.mjs" "$plat" "$url" "$status" "$mode" || true
    [[ "$status" == error ]] && echo "error" > "$RUNNER_TEMP/deploy-status/$plat.reported"
  fi
}

# Serialized Convex env setter so concurrent native jobs never contend on packages/backend
convex_env_locked() {
  (
    flock -x 9
    cd "$root/packages/backend"
    source "$ci_dir/convex-env.sh"
    convex_env "$@"
  ) 9>"$RUNNER_TEMP/convex-env.lock"
}

mapfile -t NATIVE_PLATFORMS < <(jq -r '.[]' <<< "$NATIVE_JSON")
mapfile -t PLUGIN_PLATFORMS < <(jq -r '.[]' <<< "$PLUGINS_JSON")
RUN_WEB=false
if [[ "$EVENT_NAME" == push || "$WEB" == true ]]; then RUN_WEB=true; fi
RUN_NATIVE=false
if [[ "$EVENT_NAME" == push && ${#NATIVE_PLATFORMS[@]} -gt 0 ]]; then RUN_NATIVE=true; fi

# Immediately report `building` for every enabled platform (in parallel with R2 kit pull)
# and register an EXIT trap so no platform can ever remain stuck in `building` on any error.
REPORTED_BUILDING=()
pid_report_start=()
if [[ "$EVENT_NAME" == push ]]; then
  if [[ "$RUN_WEB" == true && "$WEB" == true ]]; then
    REPORTED_BUILDING+=(web)
    report_platform web '' building build &
    pid_report_start+=("$!")
  fi
  if [[ "$RUN_NATIVE" == true ]]; then
    for plat in "${NATIVE_PLATFORMS[@]}"; do
      REPORTED_BUILDING+=("$plat")
      report_platform "$plat" '' building build &
      pid_report_start+=("$!")
    done
  fi
fi

finalize_unreported_errors() {
  (( ${#REPORTED_BUILDING[@]} > 0 )) || return 0
  for plat in "${REPORTED_BUILDING[@]}"; do
    if [[ ! -f "$RUNNER_TEMP/deploy-status/$plat.reported" ]]; then
      local site=""
      [[ "$plat" == web ]] && site=$(cat "$RUNNER_TEMP/deploy-status/web.site" 2>/dev/null || true)
      report_platform "$plat" "$site" error build
    fi
  done
}
trap finalize_unreported_errors EXIT

# 1. Pull compact R2 kit + only the platform bases we actually need (ONCE for the whole runner, ~5-6s!)
# In parallel, install appdrop@0.12.0 once into a dedicated dir so concurrent native publishes never race bunx cache.
pid_appdrop=""
if [[ "$RUN_NATIVE" == true ]]; then
  (
    mkdir -p "$RUNNER_TEMP/appdrop-cli"
    cd "$RUNNER_TEMP/appdrop-cli"
    bun add --silent appdrop@0.12.0
  ) >/dev/null 2>&1 &
  pid_appdrop=$!
fi

KIT_READY=false
if [[ "${EXACT_FAST_REPACK:-1}" == "1" ]]; then
  targets=()
  [[ "$WEB" == true ]] && targets+=(web)
  if [[ "$RUN_NATIVE" == true ]]; then targets+=("${NATIVE_PLATFORMS[@]}"); fi
  if (( ${#targets[@]} > 0 )); then
    target_csv=$(IFS=,; echo "${targets[*]}")
    if bash "$ci_dir/r2-kit.sh" "$target_csv"; then
      source "${RUNNER_TEMP}/exact-r2-kit/env.sh"
      KIT_READY=true
    else
      echo "::notice::Fast R2 kit unavailable; falling back to setup.sh"
    fi
  fi
fi

if [[ -n "$pid_appdrop" ]]; then
  if wait "$pid_appdrop" && [[ -x "$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop" ]]; then
    export EXACT_APPDROP_BIN="$RUNNER_TEMP/appdrop-cli/node_modules/.bin/appdrop"
  fi
fi
if (( ${#pid_report_start[@]} > 0 )); then
  for rpid in "${pid_report_start[@]}"; do
    wait "$rpid" || true
  done
fi

# Helper: lazily fetch GitHub Releases fallback cache tags only if fast R2 path is disabled or refused
ensure_fallback_cache_meta() {
  if [[ -n "${EXACT_CACHE_TAGS:-}" && -n "${FALLBACK_EXACT_REF:-}" ]]; then return 0; fi
  local repo="disposabl-dev/create-disposabl-app" meta
  meta=$(gh api --paginate --slurp "repos/$repo/releases?per_page=100" | jq -f "$ci_dir/cache-sets.jq" |
    jq -er 'first // error("No four-platform Exact cache has passed refresh")')
  export FALLBACK_EXACT_REF=$(jq -er '.exact' <<< "$meta")
  export EXACT_CACHE_TAGS=$(jq -er '.tags | tojson' <<< "$meta")
}

# Fallback web setup if R2 kit wasn't used
if [[ "$WEB" == true && "$KIT_READY" != true ]]; then
  ensure_fallback_cache_meta
  WEB_FB_ENV="$RUNNER_TEMP/web-fb.env"
  : > "$WEB_FB_ENV"
  EXACT_REF="$FALLBACK_EXACT_REF" GITHUB_ENV="$WEB_FB_ENV" bash "$ci_dir/setup.sh" web
  set -a && source "$WEB_FB_ENV" && set +a
fi

# 2. Install workspace dependencies ONCE (backend + apps/apps) + run before_build hooks ONCE before fan-out
if [[ "$RUN_WEB" == true || "$RUN_NATIVE" == true ]]; then
  if [[ "${PREVIEW_BUILD_ONLY:-false}" != true ]]; then
    (cd "$root/packages/backend" && bun install --frozen-lockfile --silent) &
    pid_be=$!
  else
    pid_be=""
  fi
  if [[ "$WEB" == true || "$RUN_NATIVE" == true ]]; then
    if [[ -n "${EXACT:-}" ]]; then
      mkdir -p "$root/apps/apps/.exact"
      ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"
    fi
    (cd "$root/apps/apps" && bun install --frozen-lockfile --silent) &
    pid_app=$!
  else
    pid_app=""
  fi
  [[ -n "$pid_be" ]] && wait "$pid_be"
  [[ -n "$pid_app" ]] && wait "$pid_app"
fi

# Resolve Convex origins ONCE for native builds (when pushing to main with native platforms)
if [[ "$RUN_NATIVE" == true ]]; then
  ORIGINS_ENV="$RUNNER_TEMP/origins.env"
  : > "$ORIGINS_ENV"
  GITHUB_ENV="$ORIGINS_ENV" bash "$ci_dir/web.sh" origins
  set -a && source "$ORIGINS_ENV" && set +a
  # Run app.json before_build hook once upfront (e.g., scripts/locales.mjs) so parallel repacks don't race
  if jq -e '(.before_build | type == "array") and (.before_build | length > 0)' "$root/apps/apps/app.json" >/dev/null 2>&1; then
    mapfile -t before_cmd < <(jq -r '.before_build[]' "$root/apps/apps/app.json")
    (cd "$root/apps/apps" && "${before_cmd[@]}")
  fi
fi

# 3. Launch Web (Convex deploy + web-build + Convex static hosting) AND all enabled native repacks CONCURRENTLY!
pids=()
names=()

if [[ "$RUN_WEB" == true ]]; then
  (
    set -euo pipefail
    WEB_OUT="$RUNNER_TEMP/web-outputs.env"
    : > "$WEB_OUT"
    rc=0
    GITHUB_OUTPUT="$WEB_OUT" bash "$ci_dir/web.sh" || rc=$?
    site=$(awk -F= '/^site=/{print substr($0,6)}' "$WEB_OUT" | tail -n 1 || true)
    url=$(awk -F= '/^url=/{print substr($0,5)}' "$WEB_OUT" | tail -n 1 || true)
    printf '%s\n' "$site" > "$RUNNER_TEMP/deploy-status/web.site"
    printf '%s\n' "$url" > "$RUNNER_TEMP/deploy-status/web.url"
    if (( rc == 0 )); then
      [[ "$WEB" == true ]] && report_platform web "$site" done build
      echo "ok" > "$RUNNER_TEMP/deploy-status/web.result"
    else
      [[ "$WEB" == true ]] && report_platform web "$site" error build
      echo "fail" > "$RUNNER_TEMP/deploy-status/web.result"
      exit "$rc"
    fi
  ) >"$RUNNER_TEMP/deploy-status/web.log" 2>&1 &
  pids+=("$!"); names+=("web")
fi

if [[ "$RUN_NATIVE" == true ]]; then
  for plat in "${NATIVE_PLATFORMS[@]}"; do
    (
      set -euo pipefail
      export PLATFORM="$plat"
      export CARGO_TARGET_DIR="$RUNNER_TEMP/target-$plat"
      export EXACT_SKIP_BEFORE_BUILD=1
      cd "$root/apps/apps"

      if [[ "$KIT_READY" == true ]]; then
        rc=0
        if [[ "$plat" == android ]]; then
          bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" repack "$plat" || rc=$?
        else
          bash "$ci_dir/native.sh" repack "$plat" || rc=$?
        fi
        if (( rc == 0 )); then
          bash "$ci_dir/native.sh" publish "$plat"
          upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
          convex_env_locked set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json"
          printf '[Install %s](%s)\n' "$plat" "$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")" >> "$RUNNER_TEMP/deploy-status/summary-$plat.md"
          report_platform "$plat" '' done build
          echo "ok" > "$RUNNER_TEMP/deploy-status/$plat.result"
          exit 0
        elif (( rc == 3 )); then
          echo "fallback" > "$RUNNER_TEMP/deploy-status/$plat.result"
          exit 0
        else
          report_platform "$plat" '' error build
          echo "fail" > "$RUNNER_TEMP/deploy-status/$plat.result"
          exit "$rc"
        fi
      else
        echo "fallback" > "$RUNNER_TEMP/deploy-status/$plat.result"
      fi
    ) >"$RUNNER_TEMP/deploy-status/$plat.log" 2>&1 &
    pids+=("$!"); names+=("$plat")
  done
fi

# Wait for all concurrent jobs and stream each platform's clean log group
overall_rc=0
for i in "${!pids[@]}"; do
  name=${names[$i]}
  rc=0
  wait "${pids[$i]}" || rc=$?
  echo "::group::Platform: $name (exit $rc)"
  cat "$RUNNER_TEMP/deploy-status/$name.log" || true
  echo "::endgroup::"
  if (( rc != 0 )); then overall_rc=1; fi
done

# 4. Run full-build fallback sequentially ONLY for any native platform that exited 3 (custom Rust/Swift/Kotlin/GPU/Widgets)
if [[ "$RUN_NATIVE" == true ]]; then
  for plat in "${NATIVE_PLATFORMS[@]}"; do
    [[ "$(cat "$RUNNER_TEMP/deploy-status/$plat.result" 2>/dev/null || true)" == fallback ]] || continue
    echo "::notice::Platform $plat requires full native compilation; running automatic fallback."
    echo "::group::Fallback full build: $plat"
    rc=0
    (
      set -euo pipefail
      ensure_fallback_cache_meta
      export PLATFORM="$plat" EXACT_REPACK_NO_RUST=0 EXACT_REF="$FALLBACK_EXACT_REF"
      FB_ENV="$RUNNER_TEMP/fb-$plat.env"
      : > "$FB_ENV"
      GITHUB_ENV="$FB_ENV" bash "$ci_dir/setup.sh" "$plat" checkout
      set -a && source "$FB_ENV" && set +a
      ln -sfn "$EXACT" "$root/apps/apps/.exact/checkout"
      cd "$root/apps/apps"
      bash "$ci_dir/native.sh" prepare "$plat" restore
      if [[ "$plat" == android ]]; then
        bash "$ci_dir/with-signing.sh" ANDROID_APK_SIGNING bash "$ci_dir/native.sh" build "$plat"
      else
        bash "$ci_dir/native.sh" build "$plat"
      fi
      bash "$ci_dir/native.sh" publish "$plat"
      upper=$(tr '[:lower:]' '[:upper:]' <<< "$plat")
      convex_env_locked set "EXACT_INSTALL_$upper" < "$RUNNER_TEMP/installer-$plat.json"
      printf '[Install %s](%s)\n' "$plat" "$(jq -er .url "$RUNNER_TEMP/installer-$plat.json")" >> "$RUNNER_TEMP/deploy-status/summary-$plat.md"
    ) || rc=$?
    echo "::endgroup::"
    if (( rc == 0 )); then
      report_platform "$plat" '' done build
      echo "ok" > "$RUNNER_TEMP/deploy-status/$plat.result"
    else
      report_platform "$plat" '' error build
      echo "fail" > "$RUNNER_TEMP/deploy-status/$plat.result"
      overall_rc=1
    fi
  done
fi

# Append install links to GitHub Step Summary
for f in "$RUNNER_TEMP"/deploy-status/summary-*.md; do
  [[ -f "$f" ]] && cat "$f" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
done

# Export web outputs for plugins & PR deployment report steps
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  {
    echo "web_site=$(cat "$RUNNER_TEMP/deploy-status/web.site" 2>/dev/null || true)"
    echo "web_url=$(cat "$RUNNER_TEMP/deploy-status/web.url" 2>/dev/null || true)"
    echo "web_result=$(cat "$RUNNER_TEMP/deploy-status/web.result" 2>/dev/null || echo skipped)"
  } >> "$GITHUB_OUTPUT"
fi

exit "$overall_rc"
