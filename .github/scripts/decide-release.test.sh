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
#   * compatible manual production-ota and the verified bootstrap floor;
#   * partial release (one platform shipped): binary changes since the
#     shipped platform binary refuse same-runtime manual recovery,
#     unchanged binary inputs still permit it (both directions);
#   * unavailable evidence fails closed for same-runtime OTA/native,
#     while a fresh runtimeVersion bump in this push still releases;
#   * preview and docs/backend/web/CI-only diffs skip the Actions API
#     entirely (trace file stays empty);
#   * platform-specific mobile JS (*.ios.*/*.android.*) is OTA-only,
#     and app package.json/bun.lock count as binary-affecting.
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
LAST_TRACE=""
run_decide() { # <label> <dir> <base> <mode> <runs> <jobsdir> <bootstrap> <ref>
  local label="$1" dir="$2" base="$3" mode="$4" runs="$5" jobsdir="$6" boot="$7" ref="$8"
  local out="$WORK/out.txt" sum="$WORK/sum.txt" log="$WORK/decide.log" trace="$WORK/trace.txt"
  : > "$out"; : > "$sum"; : > "$trace"
  ( cd "$dir" && GITHUB_SHA=$(git rev-parse HEAD) GITHUB_REF="$ref" \
      BASE_SHA="$base" MODE="$mode" \
      DECIDE_RUNS_FILE="$runs" DECIDE_JOBS_DIR="$jobsdir" \
      DECIDE_BOOTSTRAP_SHA="$boot" DECIDE_TRACE_FILE="$trace" GITHUB_RUN_ID=424242 \
      GITHUB_REPOSITORY=test/test GITHUB_OUTPUT="$out" \
      GITHUB_STEP_SUMMARY="$sum" bash "$DECIDE" >"$log" 2>&1 )
  local rc=$?
  LAST_TRACE=$(cat "$trace")
  if [ $rc -ne 0 ]; then
    fail "$label (decide exited $rc)"; cat "$log"; LAST_OUT="native=? ota=? macos=?"; return
  fi
  LAST_OUT=$(printf 'native=%s ota=%s macos=%s' \
    "$(sed -n 's/^native=//p' "$out")" "$(sed -n 's/^ota=//p' "$out")" "$(sed -n 's/^macos=//p' "$out")")
}
assert_trace_empty() { # <label>
  if [ -z "$LAST_TRACE" ]; then pass "$1"; else fail "$1 (unexpected API trace: $LAST_TRACE)"; fi
}
assert_trace_nonempty() { # <label>
  if [ -n "$LAST_TRACE" ]; then pass "$1"; else fail "$1 (expected an evidence API fetch)"; fi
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
assert_trace_empty "B docs after held drift: no evidence API lookup"
printf '// backend\n' >> "$B/packages/backend/package.json"; commit_all "$B" backend; B4=$LAST_SHA
run_decide "B backend after held drift: zero Mac" "$B" "$B3" auto "$WORK/bruns.json" "$BJ" "" "$MAIN_REF"
expect "B backend after held drift: zero Mac" false false false
assert_trace_empty "B backend after held drift: no evidence API lookup"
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
assert_trace_empty "D PR preview: no evidence API lookup"
run_decide "D PR ref production-native ignored without API" "$D" "" production-native "$WORK/druns-empty.json" "$DJ" "$D1" refs/pull/13/merge
expect "D PR ref production-native ignored without API" false false false
assert_trace_empty "D PR preview manual mode: no evidence API lookup"

# === Repo E: partial iOS-only release, incompatible vs recovery ========
E="$WORK/e"; make_repo "$E"; E1=$LAST_SHA
EJ="$WORK/ejobs"; mkdir -p "$EJ"
write_jobs "$EJ" 111 success success
write_runs "$WORK/eruns.json" 111 "$E1" push
write_config "$E" 2.0; commit_all "$E" bump; EB=$LAST_SHA
write_jobs "$EJ" 222 success failure
write_runs "$WORK/eruns.json" 222 "$EB" push 111 "$E1" push
js_change "$E"; EC=$LAST_SHA
run_decide "E partial ios-only + JS push holds OTA, no rebuild" "$E" "$EB" auto "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E partial ios-only + JS push holds OTA, no rebuild" false false false
run_decide "E partial ios-only unchanged inputs: manual recovery allowed" "$E" "" production-native "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E partial ios-only unchanged inputs: manual recovery allowed" true true true
printf 'swift2\n' > "$E/apps/app/public/Native.swift"; commit_all "$E" swift; ED=$LAST_SHA
run_decide "E partial ios-only + swift change: auto holds all" "$E" "$EC" auto "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E partial ios-only + swift change: auto holds all" false false false
run_decide "E partial ios-only + swift change: manual native refused (bump due)" "$E" "" production-native "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E partial ios-only + swift change: manual native refused (bump due)" false false false
run_decide "E partial ios-only + swift change: manual OTA held" "$E" "" production-ota "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E partial ios-only + swift change: manual OTA held" false false false
write_config "$E" 3.0; commit_all "$E" bump3
run_decide "E bump to 3.0 after incompatible partial releases" "$E" "$ED" auto "$WORK/eruns.json" "$EJ" "" "$MAIN_REF"
expect "E bump to 3.0 after incompatible partial releases" true true true

# === Repo F: partial Android-only release (symmetric) ===================
F="$WORK/f"; make_repo "$F"; F1=$LAST_SHA
FJ="$WORK/fjobs"; mkdir -p "$FJ"
write_jobs "$FJ" 111 success success
write_runs "$WORK/fruns.json" 111 "$F1" push
write_config "$F" 2.0; commit_all "$F" bump; FB=$LAST_SHA
write_jobs "$FJ" 222 failure success
write_runs "$WORK/fruns.json" 222 "$FB" push 111 "$F1" push
run_decide "F partial android-only unchanged inputs: manual recovery allowed" "$F" "" production-native "$WORK/fruns.json" "$FJ" "" "$MAIN_REF"
expect "F partial android-only unchanged inputs: manual recovery allowed" true true true
printf 'kotlin\n' > "$F/apps/app/public/Native.kt"; commit_all "$F" kotlin
run_decide "F partial android-only + kt change: manual native refused (bump due)" "$F" "" production-native "$WORK/fruns.json" "$FJ" "" "$MAIN_REF"
expect "F partial android-only + kt change: manual native refused (bump due)" false false false

# === Repo G: unavailable evidence fails closed (same-runtime) ============
G="$WORK/g"; make_repo "$G"; G1=$LAST_SHA
GJ="$WORK/gjobs"; mkdir -p "$GJ"
write_jobs "$GJ" 111 success success
write_runs "$WORK/gruns.json" 111 "$G1" push
js_change "$G"; G2=$LAST_SHA
GEMPTY="$WORK/gjobs-empty"; mkdir -p "$GEMPTY"
run_decide "G unavailable runs list: manual same-runtime native refused" "$G" "" production-native "$WORK/no-such-runs.json" "$GJ" "" "$MAIN_REF"
expect "G unavailable runs list: manual same-runtime native refused" false false false
assert_trace_nonempty "G unavailable runs list: evidence was attempted"
run_decide "G unavailable jobs payload: manual same-runtime native refused" "$G" "" production-native "$WORK/gruns.json" "$GEMPTY" "" "$MAIN_REF"
expect "G unavailable jobs payload: manual same-runtime native refused" false false false
run_decide "G unavailable jobs payload: auto JS OTA held closed" "$G" "$G1" auto "$WORK/gruns.json" "$GEMPTY" "" "$MAIN_REF"
expect "G unavailable jobs payload: auto JS OTA held closed" false false false
run_decide "G unavailable evidence: manual OTA held closed" "$G" "" production-ota "$WORK/no-such-runs.json" "$GJ" "" "$MAIN_REF"
expect "G unavailable evidence: manual OTA held closed" false false false
write_config "$G" 2.0; commit_all "$G" bump
run_decide "G unavailable evidence + fresh bump push still releases native" "$G" "$G2" auto "$WORK/no-such-runs.json" "$GJ" "" "$MAIN_REF"
expect "G unavailable evidence + fresh bump push still releases native" true true true
run_decide "G unavailable evidence at bump commit: manual native allowed (fresh)" "$G" "" production-native "$WORK/no-such-runs.json" "$GJ" "" "$MAIN_REF"
expect "G unavailable evidence at bump commit: manual native allowed (fresh)" true true true

# === Repo H: irrelevant diffs skip the evidence API entirely =============
H="$WORK/h"; make_repo "$H"; H1=$LAST_SHA
HJ="$WORK/hjobs"; mkdir -p "$HJ"
write_jobs "$HJ" 111 success success
write_runs "$WORK/hruns.json" 111 "$H1" push
printf '// backend\n' >> "$H/packages/backend/package.json"; commit_all "$H" backend; H2=$LAST_SHA
run_decide "H backend-only push: all false" "$H" "$H1" auto "$WORK/hruns.json" "$HJ" "" "$MAIN_REF"
expect "H backend-only push: all false" false false false
assert_trace_empty "H backend-only push: no evidence API lookup"
mkdir -p "$H/docs"; printf '# docs\n' > "$H/docs/note.md"; commit_all "$H" docs; H3=$LAST_SHA
run_decide "H docs-only push: all false" "$H" "$H2" auto "$WORK/hruns.json" "$HJ" "" "$MAIN_REF"
expect "H docs-only push: all false" false false false
assert_trace_empty "H docs-only push: no evidence API lookup"
mkdir -p "$H/.github"; printf 'ci\n' > "$H/.github/ci-note.txt"; commit_all "$H" ci; H4=$LAST_SHA
run_decide "H CI-only push: all false" "$H" "$H3" auto "$WORK/hruns.json" "$HJ" "" "$MAIN_REF"
expect "H CI-only push: all false" false false false
assert_trace_empty "H CI-only push: no evidence API lookup"
printf 'export default 1\n' > "$H/apps/app/routes/page.web.tsx"; commit_all "$H" web
run_decide "H web-only app push: all false" "$H" "$H4" auto "$WORK/hruns.json" "$HJ" "" "$MAIN_REF"
expect "H web-only app push: all false" false false false
assert_trace_empty "H web-only app push: no evidence API lookup"

# === Repo I: platform-specific mobile JS is OTA-only ======================
I="$WORK/i"; make_repo "$I"; I1=$LAST_SHA
IJ="$WORK/ijobs"; mkdir -p "$IJ"
write_jobs "$IJ" 111 success success
write_runs "$WORK/iruns.json" 111 "$I1" push
mkdir -p "$I/apps/app/components"; printf 'export default 1\n' > "$I/apps/app/components/Thing.ios.tsx"; commit_all "$I" ios-js; I2=$LAST_SHA
run_decide "I *.ios.tsx push: OTA only, no native build" "$I" "$I1" auto "$WORK/iruns.json" "$IJ" "" "$MAIN_REF"
expect "I *.ios.tsx push: OTA only, no native build" false true false
assert_trace_nonempty "I *.ios.tsx push: evidence verified released runtime"
printf 'export default 2\n' > "$I/apps/app/components/Thing.android.tsx"; commit_all "$I" android-js; I3=$LAST_SHA
run_decide "I *.android.tsx push: OTA only, no native build" "$I" "$I2" auto "$WORK/iruns.json" "$IJ" "" "$MAIN_REF"
expect "I *.android.tsx push: OTA only, no native build" false true false
mkdir -p "$I/apps/app/lib"; printf 'export default 1\n' > "$I/apps/app/lib/authStorage.native.ts"; commit_all "$I" native-js
run_decide "I *.native.ts push: OTA only, no native build" "$I" "$I3" auto "$WORK/iruns.json" "$IJ" "" "$MAIN_REF"
expect "I *.native.ts push: OTA only, no native build" false true false

# === Repo J: app dependency manifest/lock are binary-affecting ============
J="$WORK/j"; make_repo "$J"; J1=$LAST_SHA
JJ="$WORK/jjobs"; mkdir -p "$JJ"
write_jobs "$JJ" 111 success success
write_runs "$WORK/jruns.json" 111 "$J1" push
printf '{"dependencies":{"x":"1"}}\n' > "$J/apps/app/package.json"
printf 'lock\n' > "$J/apps/app/bun.lock"; commit_all "$J" deps; J2=$LAST_SHA
run_decide "J app package.json+bun.lock under released rv: bump due, held" "$J" "$J1" auto "$WORK/jruns.json" "$JJ" "" "$MAIN_REF"
expect "J app package.json+bun.lock under released rv: bump due, held" false false false
run_decide "J app deps change: manual native refused (bump due)" "$J" "" production-native "$WORK/jruns.json" "$JJ" "" "$MAIN_REF"
expect "J app deps change: manual native refused (bump due)" false false false
run_decide "J app deps change: manual OTA held" "$J" "" production-ota "$WORK/jruns.json" "$JJ" "" "$MAIN_REF"
expect "J app deps change: manual OTA held" false false false
write_config "$J" 2.0; commit_all "$J" bump
run_decide "J bump after deps change releases native+conditional OTA" "$J" "$J2" auto "$WORK/jruns.json" "$JJ" "" "$MAIN_REF"
expect "J bump after deps change releases native+conditional OTA" true true true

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
if grep -Fq "!cancelled()" "$DEPLOY_YML" && grep -Fq "needs.main.result == 'success'" "$DEPLOY_YML"; then
  pass "ota gate requires main success and not cancelled"
else fail "ota gate requires main success and not cancelled"; fi
ota_gate() { # <main_result> <cancelled 0|1> <ota> <native> <ios> <android> -> mirrors ota job if
  if [ "$2" = 1 ]; then echo false; return; fi
  if [ "$1" != success ] || [ "$3" != true ]; then echo false; return; fi
  if [ "$4" != true ] || { [ "$5" = success ] && [ "$6" = success ]; }; then echo true; else echo false; fi
}
assert_eq "gate released OTA with skipped native jobs publishes" "$(ota_gate success 0 true false skipped skipped)" true
assert_eq "gate released OTA with ios macos-only job success publishes" "$(ota_gate success 0 true false success skipped)" true
assert_eq "gate native=true skipped ios blocks OTA" "$(ota_gate success 0 true true skipped success)" false
assert_eq "gate native=true cancelled android blocks OTA" "$(ota_gate success 0 true true success cancelled)" false
assert_eq "gate native success+success publishes" "$(ota_gate success 0 true true success success)" true
assert_eq "gate cancelled workflow blocks OTA" "$(ota_gate success 1 true false success success)" false
assert_eq "gate main failure blocks OTA" "$(ota_gate failure 0 true false success success)" false
assert_eq "gate main cancelled blocks OTA" "$(ota_gate cancelled 0 true false success success)" false
assert_eq "gate ota=false blocks OTA" "$(ota_gate success 0 false false success success)" false

echo "decide-release tests: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
