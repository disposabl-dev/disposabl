#!/usr/bin/env bash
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

BIN_RE='^apps/app/(one\.config\.ts|package\.json|bun\.lock|package-lock\.json)$|^apps/app/scripts/patch-native-deps\.mjs$|^apps/app/public/|\.(swift|kt)$|(^|/)routes/_desktop\.ts$|(^|/)routes/_commands\.ts$'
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

ota_eligible_app=false
native_mobile_current=false; desktop_current=false
irrelevant_current=false
why_diff=""
if [ "$have_base" = true ]; then
  changed_nonmd=$(printf '%s\n' "$changed" | grep -v '\.md$' || true)
  app_files=$(printf '%s\n' "$changed_nonmd" | grep '^apps/app/' || true)
  if [ -n "$app_files" ]; then
    why_diff="app files changed"
    ota_files=$(printf '%s\n' "$app_files" | grep -vE '\.(web|macos)\.' || true)
    [ -n "$ota_files" ] && ota_eligible_app=true
  fi
  native_files=$(printf '%s\n' "$changed" | grep -E "$BIN_RE" || true)
  if [ -n "$native_files" ]; then
    why_diff="native-affecting files changed"
    mobile_native_files=$(printf '%s\n' "$native_files" | grep -vE "$DESKTOP_RE" || true)
    [ -n "$mobile_native_files" ] && native_mobile_current=true
  fi
  desktop_files=$(printf '%s\n' "$changed_nonmd" | grep -E "$DESKTOP_RE" || true)
  [ -n "$desktop_files" ] && desktop_current=true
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

released=false; partial_release=false; requires_bump=false
fresh_rv=false
verified_sha=""; ios_release_sha=""; android_release_sha=""
jobs_lookups=0

emit_outputs() {
  local n="$1" o="$2" m="$3" w="$4"
  {
    echo "### Release gating (mode=$mode, main=$is_main)"
    echo "- ota_eligible=$ota_eligible_app desktop=$desktop_current native_mobile_current=$native_mobile_current irrelevant=$irrelevant_current"
    echo "- runtimeVersion=$rv_old -> $rv_new changed=$rv_changed released=$released partial=$partial_release verified=${verified_sha:-none} ios_release=${ios_release_sha:-none} android_release=${android_release_sha:-none} requires_bump=$requires_bump fresh_rv=$fresh_rv evidence_error=$evidence_error jobs_lookups=$jobs_lookups/$max_jobs_lookups"
    echo "- native=$n ota=$o macos=$m ($w)"
  } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
  echo "gating: native=$n ota=$o macos=$m ($w)"
  local kv
  for kv in "native=$n" "ota=$o" "macos=$m"; do
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "$kv" >> "$GITHUB_OUTPUT"; else echo "$kv"; fi
  done
}

trace_api() {
  if [ -n "${DECIDE_TRACE_FILE:-}" ]; then printf '%s\n' "$1" >> "$DECIDE_TRACE_FILE"; fi
}

if [ "$mode" = preview-native ] && [ "${GITHUB_EVENT_NAME:-}" = workflow_dispatch ]; then
  if [ "$is_main" != true ] && [ "${PREVIEW_NATIVE:-}" = true ]; then
    emit_outputs true false true "temporary native artifact verification"
  else
    emit_outputs false false false "native preview verification disabled"
  fi
  exit 0
fi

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
ios = step_ok("Build iOS and macOS artifacts", "Upload IPA to Backblaze") or step_ok(
    "Build iOS app and upload to AppDrop, then macOS app", "Package IPA and upload to AppDrop")
android = step_ok("Build Android artifact", "Upload APK to Backblaze") or step_ok(
    "Build Android app and upload to AppDrop", "Upload APK to AppDrop")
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

if [ -n "$bootstrap_sha" ] && [ "$bootstrap_sha" != "$head_sha" ] \
   && git rev-parse --verify -q "$bootstrap_sha" >/dev/null 2>&1 \
   && git merge-base --is-ancestor "$bootstrap_sha" "$head_sha" 2>/dev/null; then
  printf '%s bootstrap bootstrap\n' "$bootstrap_sha" >> "$candidates_file"
fi

candidate_relevant() {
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

drift_since() {
  local sha="$1"
  [ -n "$sha" ] || return 1
  [ "$sha" != "$head_sha" ] || return 1
  local d=""
  d=$(git diff --name-only "$sha" "$head_sha" 2>/dev/null || true)
  [ -n "$d" ] || return 1
  grep -Eq "$BIN_RE" <<<"$d"
}
requires_bump=false
if drift_since "$ios_release_sha" || drift_since "$android_release_sha"; then
  requires_bump=true
fi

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

native=false; ota=false; macos=false
why="web-only preview (non-main ref: no automatic native/OTA/macOS)"
hold_bump="binary-affecting drift since shipped platform binary (ios=${ios_release_sha:-none} android=${android_release_sha:-none}) under runtimeVersion $rv_new without a bump: OTA and same-runtime native rebuild held; bump runtimeVersion in apps/app/one.config.ts, then push or dispatch production-native"
hold_unreleased="no verified successful production iOS+Android release for runtimeVersion $rv_new (no completed main run with both binary upload steps successful): OTA held closed; recover with mode=production-native from main once the release failure cause is fixed"
hold_partial="partial production release for runtimeVersion $rv_new (ios=${ios_release_sha:-none} android=${android_release_sha:-none}): OTA held until both platforms ship this runtime; production-native recovery is allowed only with binary inputs unchanged since the shipped platform sha"
hold_evidence="Actions evidence unavailable: fail closed for same-runtime OTA/native (cannot verify shipped platform binaries or drift for runtimeVersion $rv_new); retry when the public Actions API answers, or land a runtimeVersion bump in the push being released"
case "$mode" in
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
    if [ "$requires_bump" = true ]; then
      native=false; ota=false
      [ "$desktop_current" = true ] && macos=true
    elif [ "$evidence_error" = true ] && [ "$fresh_rv" != true ]; then
      native=false; ota=false
      [ "$desktop_current" = true ] && macos=true
    else
      if [ "$rv_changed" = true ] || [ "$native_mobile_current" = true ]; then
        native=true
      elif [ "$have_base" != true ] && [ "$released" != true ]; then
        native=true
      fi
      if [ "$desktop_current" = true ] || [ "$native" = true ]; then macos=true; fi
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
