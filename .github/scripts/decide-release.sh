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
#
# Evidence is now fetched lazily, bounded, and targeted (public API; this
# repo is public, no token/permissions needed):
#   * Early return (no API call at all) for non-main previews, mode=
#     web-only / production-macos, and main auto pushes whose diff is
#     docs/backend/web-only/CI-only only — the three outputs are
#     decided purely from the diff classification below.
#   * Otherwise one runs-list call (per_page=30, curl timeouts) and job
#     lookups ONLY for relevant candidates (at most 6): ancestors whose
#     runtimeVersion matches the configured one and which could have
#     shipped a mobile binary (workflow_dispatch, root commit, or a
#     commit whose parent diff is binary-affecting). Routine JS-only
#     runs are skipped without a jobs call, so a normal OTA merge does
#     not burn the unauthenticated jobs rate limit scanning history.
# The one exception is the documented bootstrap floor below: run
# 48378713517 at aab90aa is verified (both upload steps succeeded) and is
# kept as a candidate so the original runtime stays released even if the
# runs list window scrolls past it. It only ever counts when its
# runtimeVersion equals the configured one and it is an ancestor of HEAD.
# Missing/unfetchable evidence fails closed: OTA is held, and a
# same-runtime native release is refused (a fresh runtimeVersion
# introduced by this very push is the exception — no earlier main head
# could have shipped a binary for it, and its same-run OTA is ordered
# after both native jobs succeed in the workflow).
#
# Per-platform partial releases are tracked separately (newest shipped
# sha per platform for the configured runtime). If only one platform
# shipped (e.g. iOS succeeded, Android failed on a bump) and
# binary-affecting inputs changed since that platform's shipped sha,
# reusing the runtime is incompatible with the binary already in the
# field: OTA and same-runtime native rebuild are held for a bump, and
# no dispatch mode bypasses that. With unchanged binary inputs the
# partial release can still be recovered by a production-native
# dispatch (rebuilds both platforms; OTA only after both succeed).
#
# Rebuild triggers are current-push only. Persisted state (an unreleased
# runtime, a partial release, or binary-affecting drift since a shipped
# platform binary) only HOLDS ota/native; it never re-triggers builds on
# later pushes (docs/backend/CI-only pushes after a held change still
# allocate zero Mac, without even an evidence lookup). Recovery:
#   * binary drift under a shipped runtime -> bump runtimeVersion in
#     apps/app/one.config.ts, then the bump push (or a
#     production-native dispatch) releases it;
#   * unreleased runtime (failed/skipped bump release) -> fix the cause,
#     then dispatch mode=production-native from main.
# Manual dispatch has no BASE_SHA, so incompatibility is computed from
# the verified-release evidence above, never from have_base.
#
# Classification: app dependency manifest/lock (apps/app/package.json,
# apps/app/bun.lock) count conservatively as binary-affecting.
# Platform-specific *mobile* JS (*.ios.* / *.android.* / *.native.*) is
# ordinary JS for OTA purposes (bundled per platform at publish time),
# not a native rebuild trigger; *.macos.* / routes/_desktop.ts are
# desktop-specific.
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
#   DECIDE_TRACE_FILE  append one line per (simulated) API fetch
#   DECIDE_MAX_JOBS_LOOKUPS  cap on jobs lookups (default 6)
set -uo pipefail

repo="${GITHUB_REPOSITORY:-disposabl-dev/disposabl-one}"
head_sha="${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || true)}"
mode="${MODE:-auto}"
base_sha="${BASE_SHA:-}"
bootstrap_sha="${DECIDE_BOOTSTRAP_SHA:-aab90aa85778a2a1e8383d12f40504936b2d7799}"
max_jobs_lookups="${DECIDE_MAX_JOBS_LOOKUPS:-6}"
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

# --- diff classification (current push only, local git: no API) ----------
# Binary-affecting build inputs. App dependency manifest/lock are
# included conservatively (a native dep change can alter the binary
# without any .swift/.kt change). *.ios.*/*.android.* JS is NOT here.
BIN_RE='^apps/app/(one\.config\.ts|package\.json|bun\.lock|package-lock\.json)$|^apps/app/scripts/patch-native-deps\.mjs$|^apps/app/public/|\.(swift|kt)$|(^|/)routes/_desktop\.ts$|(^|/)routes/_commands\.ts$'
NATIVE_RE="$BIN_RE"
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
irrelevant_current=false
why_diff=""
if [ "$have_base" = true ]; then
  changed_nonmd=$(printf '%s\n' "$changed" | grep -v '\.md$' || true)
  app_files=$(printf '%s\n' "$changed_nonmd" | grep '^apps/app/' || true)
  if [ -n "$app_files" ]; then
    app_affecting=true; why_diff="app files changed"
    # Mobile platform JS (*.ios.*/*.android.*/*.native.*) and shared JS
    # are OTA-eligible; only web-only and macOS-only files are not.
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
  # Docs/backend/web-only/CI-only diff: nothing here can alter a mobile
  # binary or its OTA bundles, so evidence is never consulted.
  irrelevant_current=true
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    case "$f" in
      *.md|packages/backend/*|.github/*|apps/app/*.web.*) ;;
      *) irrelevant_current=false ;;
    esac
  done <<EOF_CHANGED
$changed
EOF_CHANGED
else
  why_diff="no diff base (first run/dispatch)"
fi
[ "$rv_changed" = true ] && why_diff="${why_diff:+$why_diff; }runtimeVersion $rv_old -> $rv_new"

# Evidence-derived state (filled in below only when actually needed).
released=false; partial_release=false; requires_bump=false
binary_since_verified=false; fresh_rv=false
verified_sha=""; ios_release_sha=""; android_release_sha=""
jobs_lookups=0

emit_outputs() { # <native> <ota> <macos> <why>
  local n="$1" o="$2" m="$3" w="$4"
  {
    echo "### Release gating (mode=$mode, main=$is_main)"
    echo "- app=$app_affecting ota_eligible=$ota_eligible_app desktop=$desktop_current native_mobile_current=$native_mobile_current binary_current=$binary_current irrelevant=$irrelevant_current"
    echo "- runtimeVersion=$rv_old -> $rv_new changed=$rv_changed released=$released partial=$partial_release verified=${verified_sha:-none} ios_release=${ios_release_sha:-none} android_release=${android_release_sha:-none} binary_since_verified=$binary_since_verified requires_bump=$requires_bump fresh_rv=$fresh_rv evidence_error=$evidence_error jobs_lookups=$jobs_lookups/$max_jobs_lookups"
    echo "- native=$n ota=$o macos=$m ($w)"
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  echo "gating: native=$n ota=$o macos=$m ($w)"
  local kv
  for kv in "native=$n" "ota=$o" "macos=$m"; do
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$kv" >> "$GITHUB_OUTPUT"; else echo "$kv"; fi
  done
}

trace_api() { # <label> — test hook only; unset in CI
  if [ -n "${DECIDE_TRACE_FILE:-}" ]; then printf '%s\n' "$1" >> "$DECIDE_TRACE_FILE"; fi
}

# --- early returns: no evidence lookup needed -----------------------------
if [ "$is_main" != true ]; then
  emit_outputs false false false "web-only preview (non-main ref: no automatic native/OTA/macOS, no evidence lookup)"
  exit 0
fi
case "$mode" in
  web-only)
    emit_outputs false false false "forced web-only (workflow_dispatch mode=web-only, no evidence lookup)"
    exit 0
    ;;
  production-macos)
    emit_outputs false false true "forced production macOS desktop release (workflow_dispatch mode=production-macos); no mobile native build, no OTA, no evidence lookup"
    exit 0
    ;;
esac
if [ "$mode" = auto ] && [ "$irrelevant_current" = true ]; then
  emit_outputs false false false "main + docs/backend/web-only/CI-only diff: no OTA/native/macOS (zero Mac, no evidence lookup)"
  exit 0
fi

# --- verified-release evidence (bounded + targeted) -----------------------
# fetch_jobs <run_id|bootstrap>: sets jobs_ios / jobs_android (step-level
# AppDrop upload success, independent of other steps in the same jobs,
# e.g. a later macOS step failing in the ios job). Returns non-zero and
# sets evidence_error when the jobs payload is unavailable/unparseable;
# a reachable payload in which a platform never uploaded is evidence
# of no shipment for that platform, not an error.
jobs_ios=false; jobs_android=false
fetch_jobs() {
  local run_id="$1"
  jobs_ios=false; jobs_android=false
  if [ "$run_id" = bootstrap ]; then jobs_ios=true; jobs_android=true; return 0; fi
  trace_api "jobs $run_id"
  local jobs_file=""
  if [ -n "${DECIDE_JOBS_DIR:-}" ]; then
    jobs_file="$DECIDE_JOBS_DIR/$run_id.json"
    if [ ! -f "$jobs_file" ]; then evidence_error=true; return 1; fi
  else
    jobs_file="$tmpdir/jobs-$run_id.json"
    if ! curl -fsSL --connect-timeout 5 --max-time 15 --retry 1 \
        -H 'Accept: application/vnd.github+json' \
        -H 'User-Agent: disposabl-decide' \
        "https://api.github.com/repos/$repo/actions/runs/$run_id/jobs?per_page=30" \
        -o "$jobs_file" 2>/dev/null; then
      evidence_error=true
      return 1
    fi
  fi
  local result_file="$tmpdir/jobs-result.txt"
  : > "$result_file"
  if ! python3 - "$jobs_file" "$result_file" <<'PY'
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
open(sys.argv[2], "w").write(f"{1 if ios else 0} {1 if android else 0}\n")
PY
  then
    evidence_error=true
    return 1
  fi
  local ios_code="" android_code=""
  read -r ios_code android_code < "$result_file" || true
  [ "$ios_code" = 1 ] && jobs_ios=true
  [ "$android_code" = 1 ] && jobs_android=true
  return 0
}

runs_file="$tmpdir/runs.json"
trace_api "runs"
if [ -n "${DECIDE_RUNS_FILE:-}" ]; then
  if [ -f "$DECIDE_RUNS_FILE" ]; then
    cp "$DECIDE_RUNS_FILE" "$runs_file"
  else
    evidence_error=true
    printf '{"workflow_runs":[]}' > "$runs_file"
  fi
else
  if ! curl -fsSL --connect-timeout 5 --max-time 15 --retry 1 \
      -H 'Accept: application/vnd.github+json' \
      -H 'User-Agent: disposabl-decide' \
      "https://api.github.com/repos/$repo/actions/workflows/deploy.yml/runs?branch=main&exclude_pull_requests=true&status=completed&per_page=30" \
      -o "$runs_file" 2>/dev/null; then
    evidence_error=true
    printf '{"workflow_runs":[]}' > "$runs_file"
  fi
fi

# Candidate runs: sha -> run_id event lines, API order (newest first;
# skip PRs and this run itself).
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
        event = str(r.get("event") or "").replace(" ", "_")
        print(f"{sha} {rid} {event}")
PY
[ -s "$candidates_file" ] || : > "$candidates_file"

# Bootstrap floor candidate (verified run 48378713517; see header).
if [ -n "$bootstrap_sha" ] && [ "$bootstrap_sha" != "$head_sha" ] \
   && git rev-parse --verify -q "$bootstrap_sha" >/dev/null 2>&1 \
   && git merge-base --is-ancestor "$bootstrap_sha" "$head_sha" 2>/dev/null; then
  printf '%s bootstrap bootstrap\n' "$bootstrap_sha" >> "$candidates_file"
fi

# A candidate could have shipped a mobile binary only if it was a manual
# dispatch, the root commit, or its parent diff touched a mobile
# binary-affecting input. Anything else (ordinary JS OTA runs) is
# skipped locally without spending a jobs lookup.
candidate_relevant() { # <sha> <event>
  local sha="$1" event="$2"
  [ "$event" = workflow_dispatch ] && return 0
  [ "$sha" = "$bootstrap_sha" ] && return 0
  if ! git rev-parse --verify -q "${sha}^" >/dev/null 2>&1; then return 0; fi
  local pdiff="" line=""
  pdiff=$(git diff --name-only "${sha}^" "$sha" 2>/dev/null || true)
  [ -z "$pdiff" ] && return 0
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    if grep -Eq "$DESKTOP_RE" <<<"$line"; then continue; fi
    if grep -Eq "$BIN_RE" <<<"$line"; then return 0; fi
  done <<EOF_PDIFF
$pdiff
EOF_PDIFF
  return 1
}

# Newest shipped sha per platform for rv_new (bounded jobs lookups).
if [ -n "$rv_new" ] && [ -s "$candidates_file" ]; then
  while read -r csha crid cevent; do
    [ -n "$csha" ] || continue
    [ -n "$ios_release_sha" ] && [ -n "$android_release_sha" ] && break
    [ "$jobs_lookups" -lt "$max_jobs_lookups" ] || break
    git rev-parse --verify -q "$csha" >/dev/null 2>&1 || continue
    git merge-base --is-ancestor "$csha" "$head_sha" 2>/dev/null || continue
    [ "$(rv_at "$csha")" = "$rv_new" ] || continue
    candidate_relevant "$csha" "${cevent:-}" || continue
    jobs_lookups=$((jobs_lookups + 1))
    fetch_jobs "$crid" || true
    if [ "$jobs_ios" = true ] && [ -z "$ios_release_sha" ]; then ios_release_sha="$csha"; fi
    if [ "$jobs_android" = true ] && [ -z "$android_release_sha" ]; then android_release_sha="$csha"; fi
    if [ "$jobs_ios" = true ] && [ "$jobs_android" = true ] && [ -z "$verified_sha" ]; then
      verified_sha="$csha"
    fi
  done < "$candidates_file"
fi

released=false
[ -n "$ios_release_sha" ] && [ -n "$android_release_sha" ] && released=true
partial_release=false
if [ -n "$ios_release_sha" ] || [ -n "$android_release_sha" ]; then
  if [ -z "$ios_release_sha" ] || [ -z "$android_release_sha" ]; then partial_release=true; fi
fi

# Binary drift since a platform's shipped binary for rv_new. Computed
# from evidence regardless of have_base, so manual dispatch (no
# BASE_SHA) cannot bypass it. With a full release this is the classic
# same-runtime drift; with a partial release it is the incompatible
# reuse case (the shipped platform binary predates binary changes).
drift_since() { # <sha>
  local sha="$1"
  [ -n "$sha" ] || return 1
  [ "$sha" != "$head_sha" ] || return 1
  local d=""
  d=$(git diff --name-only "$sha" "$head_sha" 2>/dev/null || true)
  [ -n "$d" ] || return 1
  grep -Eq "$BIN_RE" <<<"$d"
}
binary_since_verified=false
if drift_since "$ios_release_sha" || drift_since "$android_release_sha"; then
  binary_since_verified=true
fi
requires_bump=false
[ "$binary_since_verified" = true ] && requires_bump=true

# Fresh runtime: rv_new was introduced by this push (rv_changed) or at
# HEAD itself (intro commit == head, incl. the root/first run). No
# earlier main head could have shipped a binary for a fresh runtime.
rv_intro_sha=""
if [ -n "$rv_new" ]; then
  for sha in $(git rev-list "$head_sha" 2>/dev/null || true); do
    [ "$(rv_at "$sha")" = "$rv_new" ] || continue
    if ! git rev-parse --verify -q "${sha}^" >/dev/null 2>&1; then rv_intro_sha="$sha"; break; fi
    parent_sha=$(git rev-parse "${sha}^" 2>/dev/null || true)
    if [ -n "$parent_sha" ] && [ "$(rv_at "$parent_sha")" != "$rv_new" ]; then rv_intro_sha="$sha"; break; fi
  done
fi
fresh_rv=false
if [ "$rv_changed" = true ] || { [ -n "$rv_intro_sha" ] && [ "$rv_intro_sha" = "$head_sha" ]; }; then
  fresh_rv=true
fi

# --- apply mode / event rules ---------------------------------------------
native=false; ota=false; macos=false
why="web-only preview (non-main ref: no automatic native/OTA/macOS)"
hold_bump="binary-affecting drift since shipped platform binary (ios=${ios_release_sha:-none} android=${android_release_sha:-none}) under runtimeVersion $rv_new without a bump: OTA and same-runtime native rebuild held; bump runtimeVersion in apps/app/one.config.ts, then push or dispatch production-native"
hold_unreleased="no verified successful production iOS+Android release for runtimeVersion $rv_new (no completed main run with both AppDrop upload steps successful): OTA held closed; recover with mode=production-native from main once the release failure cause is fixed"
hold_partial="partial production release for runtimeVersion $rv_new (ios=${ios_release_sha:-none} android=${android_release_sha:-none}): OTA held until both platforms ship this runtime; production-native recovery is allowed only with binary inputs unchanged since the shipped platform sha"
hold_evidence="Actions evidence unavailable: fail closed for same-runtime OTA/native (cannot verify shipped platform binaries or drift for runtimeVersion $rv_new); retry when the public Actions API answers, or land a runtimeVersion bump in the push being released"
case "$mode" in
  web-only|production-macos)
    # Handled by the early returns above; kept for completeness.
    why="handled before evidence lookup"
    ;;
  production-ota)
    if [ "$requires_bump" = true ]; then
      why="production-ota held: $hold_bump"
    elif [ "$evidence_error" = true ]; then
      why="production-ota held: $hold_evidence"
    elif [ "$released" != true ]; then
      if [ "$partial_release" = true ]; then
        why="production-ota held: $hold_partial"
      else
        why="production-ota held: $hold_unreleased"
      fi
    else
      ota=true
      why="forced production OTA (workflow_dispatch mode=production-ota) for verified released runtimeVersion $rv_new"
    fi
    ;;
  production-native)
    if [ "$requires_bump" = true ]; then
      why="production-native refused: $hold_bump (manual dispatch does not bypass a required runtimeVersion bump)"
    elif [ "$evidence_error" = true ] && [ "$fresh_rv" != true ]; then
      why="production-native refused: $hold_evidence (a recovery dispatch is a same-runtime release)"
    else
      native=true; ota=true; macos=true
      if [ "$released" = true ]; then
        why="forced production native release (workflow_dispatch mode=production-native) for released runtimeVersion $rv_new; OTA publishes only after both native jobs succeed in this run"
      elif [ "$partial_release" = true ]; then
        why="forced production native recovery (workflow_dispatch mode=production-native): $hold_partial; binary inputs unchanged since the shipped platform binary, so this run rebuilds both platforms and OTA publishes only after both succeed"
      else
        why="forced production native release (workflow_dispatch mode=production-native): first verified release for runtimeVersion $rv_new; OTA publishes only after both native jobs succeed in this run"
      fi
    fi
    ;;
  auto|*)
    # is_main is guaranteed here (non-main returned early).
    if [ "$requires_bump" = true ]; then
      native=false; ota=false
      [ "$desktop_current" = true ] && macos=true
    elif [ "$evidence_error" = true ] && [ "$fresh_rv" != true ]; then
      # Same-runtime release with unavailable evidence: fail closed.
      native=false; ota=false
      [ "$desktop_current" = true ] && macos=true
    else
      # Native rebuild triggers are current-push only (never persisted
      # holds), and never under a runtime with binary drift.
      if [ "$rv_changed" = true ] || [ "$native_mobile_current" = true ]; then
        native=true
      elif [ "$have_base" != true ] && [ "$released" != true ]; then
        native=true
      fi
      # Desktop: desktop-specific current change, or a native/full
      # release in this run. Ordinary shared-JS OTA pushes: no desktop.
      if [ "$desktop_current" = true ] || [ "$native" = true ]; then macos=true; fi
      # OTA: same-run native release (ordered after its success in the
      # ota job), or a compatible change under an already-released
      # runtime. Unreleased/partial + no same-run release = held closed.
      if [ "$native" = true ]; then
        ota=true
      elif [ "$released" = true ] && [ "$ota_eligible_app" = true ]; then
        ota=true
      elif [ "$released" = true ] && [ "$have_base" != true ]; then
        ota=true
      fi
    fi
    if [ "$requires_bump" = true ]; then
      why="main push held: $hold_bump (no rebuild is triggered by the persisted hold; later docs/backend/web-only/CI-only pushes allocate zero Mac)"
    elif [ "$evidence_error" = true ] && [ "$fresh_rv" != true ]; then
      why="main push held: $hold_evidence (web still deployed; desktop builds only for a desktop-specific change)"
    elif [ "$released" != true ] && [ "$native" != true ]; then
      if [ "$partial_release" = true ]; then
        why="main push held: $hold_partial (later pushes do not gratuitously rebuild native; web still deployed)"
      else
        why="main push held: $hold_unreleased (later pushes do not gratuitously rebuild native; web still deployed)"
      fi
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
    ;;
esac

emit_outputs "$native" "$ota" "$macos" "$why"
