#!/usr/bin/env bash
# Regression tests for .github/scripts/decide-release.sh.
# Builds synthetic git histories and Actions API fixtures, then runs the
# real gating script against them. No network. Run: bash this file.
# Covered defects:
#   * runtimeVersion bump whose native release failed/was skipped/
#     cancelled, then a later JS push (and manual production-ota) must
#     not publish OTA for the unreleased runtime;
#   * manual dispatch without BASE_SHA must not bypass incompatibility,
#     and production-native must refuse a same-runtime rebuild when
#     binary-affecting drift exists under a released runtime;
#   * docs/backend pushes after a held change allocate zero Mac (no
#     gratuitous rebuilds from persisted holds);
#   * ordinary shared-JS OTA pushes build no desktop; desktop-specific
#     changes and mode=production-macos do;
#   * same-run OTA ordering in deploy.yml (anchored greps + truth table);
#   * compatible manual production-ota and the verified bootstrap floor.
set -uo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/../.." && pwd)
DECIDE="$SCRIPT_DIR/decide-release.sh"
DEPLOY_YML="$REPO_ROOT/.github/workflows/deploy.yml"

PASS=0; FAIL=0
pass() { PASS=$((PASS + 1)); echo "ok - $1"; }
fail() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; }
assert_eq() { # <label> <actual> <expected>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (got '$2', want '$3')"; fi
}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

write_config() { # <dir> <rv>
  mkdir -p "$1/apps/app/routes" "$1/apps/app/public" "$1/packages/backend"
  cat > "$1/apps/app/one.config.ts" <<EOF
export default { native: { app: { updates: { runtimeVersion: '$2' } } } }
EOF
}
commit_all() { # <dir> <msg> ; sets LAST_SHA
  git -C "$1" add -A >/dev/null
  git -C "$1" commit -qm "$2" >/dev/null
  LAST_SHA=$(git -C "$1" rev-parse HEAD)
}
make_repo() { # <dir>
  mkdir -p "$1"
  git init -q -b main "$1"
  git -C "$1" config user.email t@t
  git -C "$1" config user.name t
  write_config "$1" 1.0
  printf 'export default 1\n' > "$1/apps/app/routes/index.tsx"
  printf '{}\n' > "$1/packages/backend/package.json"
  commit_all "$1" init
}
js_change() { printf '// js %s\n' "$RANDOM$RANDOM" >> "$1/apps/app/routes/index.tsx"; commit_all "$1" js; }

write_jobs() { # <jobs_dir> <run_id> <ios_step> <android_step>
  mkdir -p "$1"
  python3 - "$1/$2.json" "$3" "$4" <<'PY'
import json, sys
ios_c, and_c = sys.argv[2], sys.argv[3]
def concl(step_c):
    return "success" if step_c == "success" else "failure"
jobs = [
  {"name": "Check + deploy web (Linux)", "conclusion": "success", "steps": []},
  {"name": "Build iOS app and upload to AppDrop, then macOS app",
   "conclusion": concl(ios_c),
   "steps": [{"name": "Build iOS app", "conclusion": "success"},
             {"name": "Package IPA and upload to AppDrop", "conclusion": ios_c}]},
  {"name": "Build Android app and upload to AppDrop",
   "conclusion": concl(and_c),
   "steps": [{"name": "Upload APK to AppDrop", "conclusion": and_c}]},
]
json.dump({"jobs": jobs}, open(sys.argv[1], "w"))
PY
}
write_runs() { # <file> [<id> <sha> <event>]...
  local file="$1"; shift
  python3 - "$file" "$@" <<'PY'
import json, sys
runs = []
args = sys.argv[2:]
for i in range(0, len(args), 3):
    runs.append({"id": int(args[i]), "head_sha": args[i+1],
                 "head_branch": "main", "event": args[i+2],
                 "status": "completed", "conclusion": "success"})
json.dump({"workflow_runs": runs}, open(sys.argv[1], "w"))
PY
}

LAST_OUT=""
run_decide() { # <label> <dir> <base> <mode> <runs> <jobsdir> <bootstrap> <ref>
  local label="$1" dir="$2" base="$3" mode="$4" runs="$5" jobsdir="$6" boot="$7" ref="$8"
  local out="$WORK/out.txt" sum="$WORK/sum.txt" log="$WORK/decide.log"
  : > "$out"; : > "$sum"
  ( cd "$dir" && GITHUB_SHA=$(git rev-parse HEAD) GITHUB_REF="$ref" \
      BASE_SHA="$base" MODE="$mode" \
      DECIDE_RUNS_FILE="$runs" DECIDE_JOBS_DIR="$jobsdir" \
      DECIDE_BOOTSTRAP_SHA="$boot" GITHUB_RUN_ID=424242 \
      GITHUB_REPOSITORY=test/test GITHUB_OUTPUT="$out" \
      GITHUB_STEP_SUMMARY="$sum" bash "$DECIDE" >"$log" 2>&1 )
  local rc=$?
  if [ $rc -ne 0 ]; then
    fail "$label (decide exited $rc)"; cat "$log"; LAST_OUT="native=? ota=? macos=?"; return
  fi
  LAST_OUT=$(printf 'native=%s ota=%s macos=%s' \
    "$(sed -n 's/^native=//p' "$out")" "$(sed -n 's/^ota=//p' "$out")" "$(sed -n 's/^macos=//p' "$out")")
}
expect() { # <label> <native> <ota> <macos>
  assert_eq "$1" "$LAST_OUT" "native=$2 ota=$3 macos=$4"
}

MAIN_REF=refs/heads/main

# === Repo A: compatible JS, failed/skipped bump, manual recovery ========
A="$WORK/a"; make_repo "$A"; A1=$LAST_SHA
js_change "$A"; A2=$LAST_SHA
AJ="$WORK/ajobs"; mkdir -p "$AJ"
write_jobs "$AJ" 111 success success
write_runs "$WORK/aruns.json" 111 "$A1" push
run_decide "A compatible shared JS (no native, no desktop)" "$A" "$A1" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A compatible shared JS (no native, no desktop)" false true false

write_config "$A" 2.0; commit_all "$A" bump; AB=$LAST_SHA
write_jobs "$AJ" 222 failure success
write_runs "$WORK/aruns.json" 222 "$AB" push 111 "$A1" push
run_decide "A bump push decides conditional same-run OTA" "$A" "$A2" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A bump push decides conditional same-run OTA" true true true

js_change "$A"; A3=$LAST_SHA
run_decide "A bump+failed release+next JS holds OTA, no rebuild" "$A" "$AB" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A bump+failed release+next JS holds OTA, no rebuild" false false false

write_jobs "$AJ" 222 skipped skipped
run_decide "A bump+skipped release+next JS holds OTA, no rebuild" "$A" "$AB" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A bump+skipped release+next JS holds OTA, no rebuild" false false false

write_jobs "$AJ" 222 cancelled cancelled
run_decide "A bump+cancelled release+next JS holds OTA" "$A" "$AB" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A bump+cancelled release+next JS holds OTA" false false false

run_decide "A manual production-ota without base, unreleased rv" "$A" "" production-ota "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A manual production-ota without base, unreleased rv" false false false

run_decide "A manual production-native recovers unreleased rv" "$A" "" production-native "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A manual production-native recovers unreleased rv" true true true

# Simulate that recovery succeeding at A3, then a later compatible JS push.
write_jobs "$AJ" 333 success success
write_runs "$WORK/aruns.json" 333 "$A3" workflow_dispatch 222 "$AB" push 111 "$A1" push
js_change "$A"
run_decide "A after verified 2.0 release, JS OTA resumes" "$A" "$A3" auto "$WORK/aruns.json" "$AJ" "" "$MAIN_REF"
expect "A after verified 2.0 release, JS OTA resumes" false true false

# === Repo B: same-runtime binary drift + docs after held ===============
B="$WORK/b"; make_repo "$B"; B1=$LAST_SHA
BJ="$WORK/bjobs"; mkdir -p "$BJ"
write_jobs "$BJ" 111 success success
write_runs "$WORK/bruns.json" 111 "$B1" push
printf 'swift\n' > "$B/apps/app/public/Native.swift"; commit_all "$B" binary; B2=$LAST_SHA
run_decide "B binary drift no bump: auto holds all, no same-rv rebuild" "$B" "$B1" auto "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B binary drift no bump: auto holds all, no same-rv rebuild" false false false
run_decide "B manual production-native without base cannot bypass bump" "$B" "" production-native "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B manual production-native without base cannot bypass bump" false false false
run_decide "B manual production-ota without base held" "$B" "" production-ota "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B manual production-ota without base held" false false false

mkdir -p "$B/docs"; printf '# docs\n' > "$B/docs/note.md"; commit_all "$B" docs; B3=$LAST_SHA
run_decide "B docs after held drift: zero Mac" "$B" "$B2" auto "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B docs after held drift: zero Mac" false false false
printf '// backend\n' >> "$B/packages/backend/package.json"; commit_all "$B" backend; B4=$LAST_SHA
run_decide "B backend after held drift: zero Mac" "$B" "$B3" auto "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B backend after held drift: zero Mac" false false false
write_config "$B" 2.0; commit_all "$B" bump
run_decide "B bump after drift releases native+conditional OTA" "$B" "$B4" auto "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B bump after drift releases native+conditional OTA" true true true

# === Repo C: desktop gating ============================================
C="$WORK/c"; make_repo "$C"; C1=$LAST_SHA
CJ="$WORK/cjobs"; mkdir -p "$CJ"
write_jobs "$CJ" 111 success success
write_runs "$WORK/cruns.json" 111 "$C1" push
printf 'export default 1\n' > "$C/apps/app/routes/foo.macos.tsx"; commit_all "$C" macos-js; C2=$LAST_SHA
run_decide "C desktop-specific push builds desktop only" "$C" "$C1" auto "$WORK/cruns.json" "$CJ" "" "$MAIN_REF"
expect "C desktop-specific push builds desktop only" false false true
js_change "$C"; C3=$LAST_SHA
run_decide "C shared JS after desktop push: OTA, no desktop" "$C" "$C2" auto "$WORK/cruns.json" "$CJ" "" "$MAIN_REF"
expect "C shared JS after desktop push: OTA, no desktop" false true false
run_decide "C manual production-macos without base" "$C" "" production-macos "$WORK/cruns.json" "$CJ" "" "$MAIN_REF"
expect "C manual production-macos without base" false false true
run_decide "C manual production-macos off-main ignored" "$C" "" production-macos "$WORK/cruns.json" "$CJ" "" refs/heads/feature
expect "C manual production-macos off-main ignored" false false false
printf 'export default 1\n' > "$C/apps/app/routes/_desktop.ts"; commit_all "$C" desktop-route
run_decide "C _desktop change: desktop builds, mobile OTA held for bump" "$C" "$C3" auto "$WORK/cruns.json" "$CJ" "" "$MAIN_REF"
expect "C _desktop change: desktop builds, mobile OTA held for bump" false false true

# === Repo D: bootstrap floor, missing evidence, PR, manual OTA ==========
D="$WORK/d"; make_repo "$D"; D1=$LAST_SHA
js_change "$D"
DJ="$WORK/djobs"; mkdir -p "$DJ"
printf '{"workflow_runs":[]}' > "$WORK/druns-empty.json"
run_decide "D bootstrap floor releases rv1.0 for compatible JS" "$D" "$D1" auto "$WORK/druns-empty.json" "$DJ" "$D1" "$MAIN_REF"
expect "D bootstrap floor releases rv1.0 for compatible JS" false true false
run_decide "D no evidence at all fails OTA closed" "$D" "$D1" auto "$WORK/druns-empty.json" "$DJ" "" "$MAIN_REF"
expect "D no evidence at all fails OTA closed" false false false
run_decide "D manual production-ota compatible via bootstrap" "$D" "" production-ota "$WORK/druns-empty.json" "$DJ" "$D1" "$MAIN_REF"
expect "D manual production-ota compatible via bootstrap" false true false
run_decide "D manual web-only forces all false" "$D" "" web-only "$WORK/druns-empty.json" "$DJ" "$D1" "$MAIN_REF"
expect "D manual web-only forces all false" false false false
run_decide "D PR ref is web-only preview" "$D" "$D1" auto "$WORK/druns-empty.json" "$DJ" "$D1" refs/pull/13/merge
expect "D PR ref is web-only preview" false false false

# === Same-run OTA ordering guard in deploy.yml ==========================
if grep -Fq "needs.ios.result == 'success' && needs.android.result == 'success'" "$DEPLOY_YML"; then
  pass "same-run guard requires both native jobs success"
else fail "same-run guard requires both native jobs success"; fi
if grep -Fq "needs.main.outputs.native != 'true' ||" "$DEPLOY_YML"; then
  pass "same-run guard only relaxes ordering when native=false"
else fail "same-run guard only relaxes ordering when native=false"; fi
if grep -Fq "Package IPA and upload to AppDrop" "$DEPLOY_YML" && grep -Fq "Upload APK to AppDrop" "$DEPLOY_YML"; then
  pass "upload step names preserved for evidence checks"
else fail "upload step names preserved for evidence checks"; fi
same_run_ota() { # <native> <ios> <android> -> mirrors anchored expression
  if [ "$1" != true ] || { [ "$2" = success ] && [ "$3" = success ]; }; then echo true; else echo false; fi
}
assert_eq "same-run native success+success publishes" "$(same_run_ota true success success)" true
assert_eq "same-run native ios failure blocks OTA" "$(same_run_ota true failure success)" false
assert_eq "same-run native android cancelled blocks OTA" "$(same_run_ota true success cancelled)" false
assert_eq "same-run native skipped blocks OTA" "$(same_run_ota true skipped skipped)" false
assert_eq "released-rv OTA (native=false) unaffected" "$(same_run_ota false skipped cancelled)" true

echo "decide-release tests: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
