#!/usr/bin/env bash
# Release gating for .github/workflows/deploy.yml (main job, "decide" step).
#
# Outputs (written to $GITHUB_OUTPUT): native / ota / macos (true|false).
#
# Core invariant: an OTA may publish only for a runtimeVersion that is
# backed by an actual successful production native release — a completed
# main-branch (non-PR) run of this workflow in which BOTH mobile AppDrop
# upload steps succeeded (`Package IPA and upload to AppDrop` for iOS and
# `Upload APK to AppDrop` for Android, checked independently at step
# level). Git history alone proves nothing: a runtimeVersion bump whose
# native release then failed/was skipped/cancelled leaves NO successful
# release for the new runtime, so later JS pushes must not OTA to it.
# Evidence comes from the public GitHub Actions REST API (this repo is
# public; no token/permissions needed):
#   GET /repos/{repo}/actions/workflows/deploy.yml/runs?branch=main
#       &exclude_pull_requests=true&status=completed&per_page=100
#   GET /repos/{repo}/actions/runs/{id}/jobs?per_page=100  (candidates only)
# The one exception is the documented bootstrap floor below: run
# 48378713517 at aab90aa is verified (both upload steps succeeded) and is
# kept as a candidate so the original runtime stays released even if the
# runs list window scrolls past it. It only ever counts when its
# runtimeVersion equals the configured one and it is an ancestor of HEAD.
# Missing/unfetchable evidence fails OTA closed (native can still be
# forced explicitly, and its same-run OTA is ordered after success).
#
# Rebuild triggers are current-push only. Persisted state (an unreleased
# runtime, or binary-affecting drift since the verified release) only
# HOLDS ota/native; it never re-triggers iOS/Android/macOS builds on
# later pushes (docs/backend/CI-only pushes after a held change still
# allocate zero Mac). Recovery from a hold is explicit:
#   * binary drift under a released runtime -> bump runtimeVersion in
#     apps/app/one.config.ts (no same-runtime OTA or same-runtime native
#     rebuild is allowed, and no dispatch mode bypasses that), then the
#     bump push (or a production-native dispatch) releases it;
#   * unreleased runtime (failed/skipped bump release) -> fix the cause,
#     then dispatch mode=production-native from main.
# Manual dispatch has no BASE_SHA, so incompatibility is computed from
# the verified-release evidence above, never from have_base.
#
# macOS desktop: ordinary shared-JS OTA pushes do NOT build desktop (and
# do not pay for the discarded iOS warm build). Desktop builds only for
# desktop-specific changes (*.macos.* / routes/_desktop.ts), as part of a
# native/full release (native=true or mode=production-native), or via
# mode=production-macos. Shared JS reaches desktop on its next desktop
# release. The One 3.2.3 iOS-runtime warm-up workaround in the ios job
# therefore runs only when a desktop build actually runs.
#
# Test hooks (used by decide-release.test.sh; unset in CI):
#   DECIDE_RUNS_FILE   path to a runs-list JSON fixture instead of curl
#   DECIDE_JOBS_DIR    dir with <run_id>.json jobs fixtures
#   DECIDE_BOOTSTRAP_SHA  override bootstrap floor (empty disables)
set -uo pipefail

repo="${GITHUB_REPOSITORY:-disposabl-dev/disposabl-one}"
head_sha="${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}"
mode="${MODE:-auto}"
base_sha="${BASE_SHA:-}"
bootstrap_sha="${DECIDE_BOOTSTRAP_SHA:-aab90aa85778a2a1e8383d12f40504936b2d7799}"
is_main=false
[ "${GITHUB_REF:-}" = refs/heads/main ] && is_main=true

tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT
candidates_file="$tmpdir/candidates.txt"
: > "$candidates_file"
evidence_error=false

parse_rv() { sed -n "s/.*runtimeVersion:[[:space:]]*['\"]\([^'\"]*\)['\"].*/\1/p" | head -n 1; }
rv_at() { git show "$1:apps/app/one.config.ts" 2>/dev/null | parse_rv || true; }

rv_new=$(rv_at "$head_sha")
if [ -z "$rv_new" ]; then rv_new=$(parse_rv < apps/app/one.config.ts 2>/dev/null || true); fi

# --- verified-release evidence -------------------------------------------
# jobs_ok <run_id|bootstrap>: true iff that run has both mobile AppDrop
# upload steps concluded success (step-level, independent of other steps
# in the same jobs, e.g. a later macOS step failing in the ios job).
jobs_ok() {
  local run_id="$1" jobs_file=""
  if [ "$run_id" = bootstrap ]; then return 0; fi
  if [ -n "${DECIDE_JOBS_DIR:-}" ]; then
    jobs_file="$DECIDE_JOBS_DIR/$run_id.json"
    [ -f "$jobs_file" ] || return 1
  else
    jobs_file="$tmpdir/jobs-$run_id.json"
    if ! curl -fsSL --retry 2 -H 'Accept: application/vnd.github+json' \
        -H 'User-Agent: disposabl-decide' \
        "https://api.github.com/repos/$repo/actions/runs/$run_id/jobs?per_page=100" \
        -o "$jobs_file" 2>/dev/null; then
      evidence_error=true
      return 1
    fi
  fi
  python3 - "$jobs_file" <<'PY'
import json, sys
try:
    jobs = json.load(open(sys.argv[1])).get("jobs", [])
except Exception:
    sys.exit(1)
def step_ok(job_name, step_name):
    for j in jobs:
        if j.get("name") == job_name:
            return any(s.get("name") == step_name and s.get("conclusion") == "success"
                       for s in j.get("steps", []))
    return False
ios = step_ok("Build iOS app and upload to AppDrop, then macOS app",
              "Package IPA and upload to AppDrop")
android = step_ok("Build Android app and upload to AppDrop",
                  "Upload APK to AppDrop")
sys.exit(0 if (ios and android) else 1)
PY
}

runs_file="$tmpdir/runs.json"
if [ -n "${DECIDE_RUNS_FILE:-}" ]; then
  if [ -f "$DECIDE_RUNS_FILE" ]; then
    cp "$DECIDE_RUNS_FILE" "$runs_file"
  else
    evidence_error=true
    printf '{"workflow_runs":[]}' > "$runs_file"
  fi
else
  if ! curl -fsSL --retry 2 -H 'Accept: application/vnd.github+json' \
      -H 'User-Agent: disposabl-decide' \
      "https://api.github.com/repos/$repo/actions/workflows/deploy.yml/runs?branch=main&exclude_pull_requests=true&status=completed&per_page=100" \
      -o "$runs_file" 2>/dev/null; then
    evidence_error=true
    printf '{"workflow_runs":[]}' > "$runs_file"
  fi
fi

# Candidate runs: sha -> run_id lines (skip PRs and this run itself).
CURRENT_RUN_ID="${GITHUB_RUN_ID:-}" python3 - "$runs_file" > "$candidates_file" <<'PY' || evidence_error=true
import json, os, sys
try:
    runs = json.load(open(sys.argv[1])).get("workflow_runs", [])
except Exception:
    sys.exit(1)
cur = os.environ.get("CURRENT_RUN_ID", "")
for r in runs:
    if r.get("event") == "pull_request":
        continue
    if r.get("head_branch") not in ("main", None):
        continue
    if cur and str(r.get("id")) == cur:
        continue
    sha, rid = r.get("head_sha"), r.get("id")
    if sha and rid:
        print(f"{sha} {rid}")
PY
[ -s "$candidates_file" ] || : > "$candidates_file"

# Bootstrap floor candidate (verified run 48378713517; see header).
if [ -n "$bootstrap_sha" ] && [ "$bootstrap_sha" != "$head_sha" ] \
   && git rev-parse --verify -q "$bootstrap_sha" >/dev/null 2>&1 \
   && git merge-base --is-ancestor "$bootstrap_sha" "$head_sha" 2>/dev/null; then
  printf '%s bootstrap\n' "$bootstrap_sha" >> "$candidates_file"
fi

# Newest ancestor (git order) with a matching configured runtimeVersion
# and a run whose both mobile upload steps succeeded = verified release.
verified_sha=""
if [ -n "$rv_new" ] && [ -f "$candidates_file" ] && [ -s "$candidates_file" ]; then
  for sha in $(git rev-list "$head_sha" 2>/dev/null || true); do
    run_ids=$(awk -v s="$sha" '$1==s {print $2}' "$candidates_file")
    [ -n "$run_ids" ] || continue
    [ "$(rv_at "$sha")" = "$rv_new" ] || continue
    for rid in $run_ids; do
      if jobs_ok "$rid"; then verified_sha="$sha"; break; fi
    done
    [ -n "$verified_sha" ] && break
  done
fi
released=false
[ -n "$verified_sha" ] && released=true

# --- diff classification (current push only) ------------------------------
BIN_RE='^apps/app/one\.config\.ts$|^apps/app/public/|\.(swift|kt)$|(^|/)routes/_desktop\.ts$|(^|/)routes/_commands\.ts$'
NATIVE_RE='^apps/app/one\.config\.ts$|^apps/app/package\.json$|^apps/app/bun\.lock$|^apps/app/public/|\.(swift|kt)$|\.(macos|ios|android|linux|windows)\.|(^|/)routes/_desktop\.ts$|(^|/)routes/_commands\.ts$'
DESKTOP_RE='\.(macos)\.|(^|/)routes/_desktop\.ts$'

have_base=false
changed=""
if [ -n "$base_sha" ] && [ "$base_sha" != 0000000000000000000000000000000000000000 ] \
   && git rev-parse --verify -q "$base_sha" >/dev/null 2>&1; then
  have_base=true
  changed=$(git diff --name-only "$base_sha" "$head_sha" 2>/dev/null || true)
fi
echo "changed files (base ${base_sha:-none}):"; echo "$changed"

rv_old=""; rv_changed=false
if [ "$have_base" = true ]; then
  rv_old=$(rv_at "$base_sha")
  if [ -n "$rv_old" ] && [ -n "$rv_new" ] && [ "$rv_old" != "$rv_new" ]; then rv_changed=true; fi
fi

app_affecting=false; ota_eligible_app=false
native_mobile_current=false; binary_current=false; desktop_current=false
why_diff=""
if [ "$have_base" = true ]; then
  changed_nonmd=$(printf '%s\n' "$changed" | grep -v '\.md$' || true)
  app_files=$(printf '%s\n' "$changed_nonmd" | grep '^apps/app/' || true)
  if [ -n "$app_files" ]; then
    app_affecting=true; why_diff="app files changed"
    ota_files=$(printf '%s\n' "$app_files" | grep -vE '\.(web|macos)\.' || true)
    [ -n "$ota_files" ] && ota_eligible_app=true
  fi
  native_files=$(printf '%s\n' "$changed" | grep -E "$NATIVE_RE" || true)
  if [ -n "$native_files" ]; then
    why_diff="native-affecting files changed"
    mobile_native_files=$(printf '%s\n' "$native_files" | grep -vE "$DESKTOP_RE" || true)
    [ -n "$mobile_native_files" ] && native_mobile_current=true
  fi
  if grep -Eq "$BIN_RE" <<<"$changed"; then binary_current=true; fi
  desktop_files=$(printf '%s\n' "$changed_nonmd" | grep -E "$DESKTOP_RE" || true)
  [ -n "$desktop_files" ] && desktop_current=true
else
  why_diff="no diff base (first run/dispatch)"
fi
[ "$rv_changed" = true ] && why_diff="${why_diff:+$why_diff; }runtimeVersion $rv_old -> $rv_new"

# Binary drift since the verified release of rv_new. Computed from
# evidence regardless of have_base, so manual dispatch (no BASE_SHA)
# cannot bypass it. A bumped rv has no verified release yet, so this
# only fires under a released runtime: same-runtime drift = bump due.
binary_since_verified=false
if [ "$released" = true ] && [ "$verified_sha" != "$head_sha" ]; then
  since_changed=$(git diff --name-only "$verified_sha" "$head_sha" 2>/dev/null || true)
  if grep -Eq "$BIN_RE" <<<"$since_changed"; then binary_since_verified=true; fi
fi
requires_bump=false
[ "$released" = true ] && [ "$binary_since_verified" = true ] && requires_bump=true

# --- apply mode / event rules ---------------------------------------------
native=false; ota=false; macos=false
why="web-only preview (non-main ref: no automatic native/OTA/macOS)"
hold_bump="binary-affecting drift since verified release ${verified_sha:-none} under released runtimeVersion $rv_new without a bump: OTA and same-runtime native rebuild held; bump runtimeVersion in apps/app/one.config.ts, then push or dispatch production-native"
hold_unreleased="no verified successful production iOS+Android release for runtimeVersion $rv_new (no completed main run with both AppDrop upload steps successful): OTA held closed; recover with mode=production-native from main once the release failure cause is fixed"
case "$mode" in
  web-only)
    why="forced web-only (workflow_dispatch mode=web-only)"
    ;;
  production-ota)
    if [ "$is_main" != true ]; then
      why="production-ota ignored: requires main ref (web-only preview deployed)"
    elif [ "$requires_bump" = true ]; then
      why="production-ota held: $hold_bump"
    elif [ "$released" != true ]; then
      why="production-ota held: $hold_unreleased"
    else
      ota=true
      why="forced production OTA (workflow_dispatch mode=production-ota) for verified released runtimeVersion $rv_new"
    fi
    ;;
  production-native)
    if [ "$is_main" != true ]; then
      why="production-native ignored: requires main ref (web-only preview deployed)"
    elif [ "$requires_bump" = true ]; then
      why="production-native refused: $hold_bump (manual dispatch does not bypass a required runtimeVersion bump)"
    else
      native=true; ota=true; macos=true
      if [ "$released" = true ]; then
        why="forced production native release (workflow_dispatch mode=production-native) for released runtimeVersion $rv_new; OTA publishes only after both native jobs succeed in this run"
      else
        why="forced production native release (workflow_dispatch mode=production-native): first verified release for runtimeVersion $rv_new; OTA publishes only after both native jobs succeed in this run"
      fi
    fi
    ;;
  production-macos)
    if [ "$is_main" != true ]; then
      why="production-macos ignored: requires main ref (web-only preview deployed)"
    else
      macos=true
      why="forced production macOS desktop release (workflow_dispatch mode=production-macos); no mobile native build and no OTA"
    fi
    ;;
  auto|*)
    if [ "$is_main" = true ]; then
      # Native rebuild triggers are current-push only (never persisted
      # holds), and never under a released runtime with binary drift.
      if [ "$requires_bump" != true ]; then
        if [ "$rv_changed" = true ] || [ "$native_mobile_current" = true ]; then
          native=true
        elif [ "$have_base" != true ] && [ "$released" != true ]; then
          native=true
        fi
      fi
      # Desktop: desktop-specific current change, or a native/full
      # release in this run. Ordinary shared-JS OTA pushes: no desktop.
      if [ "$desktop_current" = true ] || [ "$native" = true ]; then macos=true; fi
      # OTA: same-run native release (ordered after its success in the
      # ota job), or a compatible change under an already-released
      # runtime. Unreleased + no same-run release = held closed.
      if [ "$requires_bump" = true ]; then
        ota=false
      elif [ "$native" = true ]; then
        ota=true
      elif [ "$released" = true ] && [ "$ota_eligible_app" = true ]; then
        ota=true
      elif [ "$released" = true ] && [ "$have_base" != true ]; then
        ota=true
      fi
      if [ "$requires_bump" = true ]; then
        why="main push held: $hold_bump (no rebuild is triggered by the persisted hold; later docs/backend/web-only/CI-only pushes allocate zero Mac)"
      elif [ "$released" != true ] && [ "$native" != true ]; then
        why="main push held: $hold_unreleased (later pushes do not gratuitously rebuild native; web still deployed)"
      elif [ "$rv_changed" = true ]; then
        why="main + runtimeVersion $rv_old -> $rv_new: production native justified; OTA publishes only after matching native jobs succeed in this run"
      elif [ "$native" = true ]; then
        why="main + $why_diff: native rebuild justified by this push; OTA publishes only after both native jobs succeed in this run"
      elif [ "$ota" = true ]; then
        why="main + $why_diff: compatible OTA for verified released runtimeVersion $rv_new (no native or desktop build)"
      elif [ "$macos" = true ]; then
        why="main + desktop-specific change: macOS desktop build only (shared JS ships to desktop on this desktop release; no mobile native/OTA)"
      else
        why="main + backend/docs/web-only/CI-only diff: no OTA/native/macOS (zero Mac)"
      fi
    fi
    ;;
esac

{
  echo "### Release gating (mode=$mode, main=$is_main)"
  echo "- app=$app_affecting ota_eligible=$ota_eligible_app desktop=$desktop_current native_mobile_current=$native_mobile_current binary_current=$binary_current"
  echo "- runtimeVersion=$rv_old -> $rv_new changed=$rv_changed released=$released verified=${verified_sha:-none} binary_since_verified=$binary_since_verified requires_bump=$requires_bump evidence_error=$evidence_error"
  echo "- native=$native ota=$ota macos=$macos ($why)"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
echo "gating: native=$native ota=$ota macos=$macos ($why)"
for kv in "native=$native" "ota=$ota" "macos=$macos"; do
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$kv" >> "$GITHUB_OUTPUT"; else echo "$kv"; fi
done
