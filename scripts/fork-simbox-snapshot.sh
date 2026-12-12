#!/usr/bin/env bash
# Fork the named SimBox snapshot spec into 4 local simulator devices.
#
#   Darwin (macOS): native simctl path. Never downloads anything.
#   Linux (x86_64): simbox native path. Runtime downloads happen ONLY when
#                   --fetch-runtimes is passed (user-initiated), via
#                   `simbox native runtime fetch <build>` from the Apple CDN.
#
# Idempotency: `simctl create` is NOT idempotent by name -- re-running it
# with an existing name exits 0 and creates a DISTINCT duplicate UDID.
# This script therefore looks up the exact device name first (parsed with
# python3; no jq assumption) and skips/reuses devices that already exist.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/fork-simbox-snapshot.sh [options]

Fork the snapshot spec (default: snapshots/simbox-poc-2promax-2duo.json)
into exactly 2x iPhone 18 Pro Max + 2x iPhone Duo devices.

  Darwin  -> xcrun simctl create "<name>" "<deviceType>" "<runtimeId>"
  Linux   -> simbox native create <name> --preset <preset> --gpu auto

Options:
  --dry-run          Print the commands that would run; create nothing.
                     Host preflight problems become warnings in this mode.
  --boot             After creating, for each device: on macOS skip boot
                     if the device state snapshot already says Booted,
                     otherwise boot it; on Linux run `simbox native boot`.
                     Then retry the screenshot up to 6 times, requiring a
                     non-empty file with a valid PNG signature (for Linux
                     Duo --dual, both *-folded/*-unfolded files). A valid
                     PNG does NOT prove SpringBoard is up (an Apple-logo
                     frame is a valid PNG) -- inspect screenshots manually.
                     Per-device boot/screenshot failures are recorded, the
                     remaining devices are still attempted, and the script
                     exits nonzero at the end if any device failed.
  --fetch-runtimes   Linux only: fetch missing (not downloaded) runtimes
                     first via `simbox native runtime fetch <build>`
                     (~8.3 GB each). Opt-in because the download is large
                     and user-initiated. Ignored on Darwin with a warning;
                     macOS never downloads anything.
  --spec <path>      Snapshot spec JSON to read (default: the repo spec).
  --prefix <prefix>  Override device names. macOS names become
                     "<prefix> ProMax 1" / "<prefix> Duo 1" etc.; Linux
                     names become "<prefix>-<spec-linux-name>".
                     Prefix must match [A-Za-z0-9._-]+.
  --out-dir <path>   Screenshot directory for --boot
                     (default: <repo>/snapshots/out).
  -h, --help         Show this help.

Requirements:
  macOS: own Xcode 27.2 with both runtimes installed
         (`xcrun simctl list runtimes` shows 24B8117 and 24B91016s).
  Linux: x86_64, Python >= 3.12, simbox installed, own Xcode supplied via
         `simbox native setup-xcode --xip <your Xcode.xip>` (never
         --no-3d-models, or iPhone Duo breaks).

This file is text only: it contains no Apple software and no secrets.
EOF
}

DRY_RUN=0
BOOT=0
BOOT_FAILURES=0
FETCH_RUNTIMES=0
SPEC=""
PREFIX=""
OUT_DIR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --boot)
      BOOT=1
      shift
      ;;
    --fetch-runtimes)
      FETCH_RUNTIMES=1
      shift
      ;;
    --spec)
      [ "$#" -ge 2 ] || { echo "error: --spec needs a path" >&2; exit 2; }
      SPEC="$2"
      shift 2
      ;;
    --prefix)
      [ "$#" -ge 2 ] || { echo "error: --prefix needs a value" >&2; exit 2; }
      PREFIX="$2"
      shift 2
      ;;
    --out-dir)
      [ "$#" -ge 2 ] || { echo "error: --out-dir needs a path" >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
if [ -z "${SPEC}" ]; then
  SPEC="${REPO_ROOT}/snapshots/simbox-poc-2promax-2duo.json"
fi
if [ -z "${OUT_DIR}" ]; then
  OUT_DIR="${REPO_ROOT}/snapshots/out"
fi

fail() {
  echo "error: $*" >&2
  exit 1
}

# In --dry-run mode a failed preflight is a warning so the plan can still
# be previewed on an unprepared host; in a real run it is fatal.
preflight_fail() {
  if [ "${DRY_RUN}" -eq 1 ]; then
    echo "warning (dry-run, continuing): $*" >&2
  else
    fail "$*"
  fi
}

print_cmd() {
  printf '+'
  printf ' %q' "$@"
  printf '\n'
}

# run_cmd <cmd...>: print the command, then execute it unless --dry-run.
run_cmd() {
  print_cmd "$@"
  if [ "${DRY_RUN}" -eq 1 ]; then
    return 0
  fi
  "$@"
}

command -v python3 >/dev/null 2>&1 || fail "python3 is required (used only to parse JSON)"
[ -f "${SPEC}" ] || fail "spec not found: ${SPEC}"

if [ -n "${PREFIX}" ]; then
  case "${PREFIX}" in
    *[!A-Za-z0-9._-]*)
      fail "--prefix must match [A-Za-z0-9._-]+ (no spaces): ${PREFIX}"
      ;;
  esac
fi

# --- Load spec with python3 (no jq assumption) -------------------------------
# Device rows (tab-separated):
#   kind  index  macName  linuxName  preset  macDeviceType  macRuntimeId  runtimeBuild
DEVICES_TSV="$(python3 - "${SPEC}" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    spec = json.load(fh)

for dev in spec["devices"]:
    fields = [
        dev["kind"],
        str(dev["index"]),
        dev["macName"],
        dev["linuxName"],
        dev["simboxPreset"],
        dev["macDeviceType"],
        dev["macRuntimeId"],
        dev["runtimeBuild"],
    ]
    assert all("\t" not in f and "\n" not in f for f in fields)
    print("\t".join(fields))
PY
)" || fail "could not parse spec: ${SPEC}"

# Runtime rows (tab-separated): build  macRuntimeId
RUNTIMES_TSV="$(python3 - "${SPEC}" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as fh:
    spec = json.load(fh)

for rt in spec["runtimes"]:
    print("\t".join([rt["build"], rt["macRuntimeId"]]))
PY
)" || fail "could not parse spec runtimes: ${SPEC}"

KIND_ARR=()
INDEX_ARR=()
MAC_NAME_ARR=()
LINUX_NAME_ARR=()
PRESET_ARR=()
DEVTYPE_ARR=()
RUNTIME_ID_ARR=()
RUNTIME_BUILD_ARR=()

while IFS="$(printf '\t')" read -r kind index mac_name linux_name preset devtype runtime_id runtime_build; do
  [ -n "${kind}" ] || continue
  effective_mac="${mac_name}"
  effective_linux="${linux_name}"
  if [ -n "${PREFIX}" ]; then
    case "${kind}" in
      iphone-duo) label="Duo" ;;
      *) label="ProMax" ;;
    esac
    effective_mac="${PREFIX} ${label} ${index}"
    effective_linux="${PREFIX}-${linux_name}"
  fi
  case "${effective_linux}" in
    *[!A-Za-z0-9._-]*)
      fail "linux instance name is not simbox-safe [A-Za-z0-9._-]: ${effective_linux}"
      ;;
  esac
  if [ "${#effective_linux}" -gt 64 ]; then
    fail "linux instance name exceeds 64 chars: ${effective_linux}"
  fi
  KIND_ARR+=("${kind}")
  INDEX_ARR+=("${index}")
  MAC_NAME_ARR+=("${effective_mac}")
  LINUX_NAME_ARR+=("${effective_linux}")
  PRESET_ARR+=("${preset}")
  DEVTYPE_ARR+=("${devtype}")
  RUNTIME_ID_ARR+=("${runtime_id}")
  RUNTIME_BUILD_ARR+=("${runtime_build}")
done <<< "${DEVICES_TSV}"

PLATFORM="$(uname -s)"
echo "snapshot: ${SPEC}"
echo "platform: ${PLATFORM}"
if [ "${DRY_RUN}" -eq 1 ]; then
  echo "mode: dry-run (nothing will be created)"
fi
if [ -n "${PREFIX}" ]; then
  echo "prefix: ${PREFIX}"
fi

# --- Helpers ------------------------------------------------------------------

# mac_rows <name>: print one "udid<TAB>state" row per exact-name match in
# $DEVICES_JSON (usually 0 or 1; >1 means a pre-existing duplicate from the
# non-idempotent `simctl create`). Exact match matters: simctl create
# silently duplicates names.
mac_rows() {
  printf '%s' "${DEVICES_JSON:-}" | python3 -c '
import json
import sys

target = sys.argv[1]
try:
    data = json.load(sys.stdin)
except Exception:
    data = {}
for devices in data.get("devices", {}).values():
    for dev in devices:
        if dev.get("name") == target:
            print("\t".join([dev.get("udid", ""), dev.get("state", "")]))
' "${1}"
}

mac_lookup_udid() {
  local rows=""
  rows="$(mac_rows "${1}")"
  if [ -n "${rows}" ]; then
    printf '%s\n' "${rows}" | head -n 1 | cut -f 1
  fi
}

# State (first exact-name match) from the $DEVICES_JSON snapshot taken at
# fork start; used to skip `simctl boot` on already-Booted devices.
mac_lookup_state() {
  local rows=""
  rows="$(mac_rows "${1}")"
  if [ -n "${rows}" ]; then
    printf '%s\n' "${rows}" | head -n 1 | cut -f 2
  fi
}

mac_lookup_count() {
  local rows=""
  rows="$(mac_rows "${1}")"
  if [ -z "${rows}" ]; then
    echo 0
  else
    printf '%s\n' "${rows}" | grep -c .
  fi
}

mac_lookup_udids() {
  local rows=""
  rows="$(mac_rows "${1}")"
  if [ -n "${rows}" ]; then
    printf '%s\n' "${rows}" | cut -f 1 | paste -sd ',' -
  fi
}

# True iff $DEVICES_JSON parses as a simctl-style object with a devices key.
mac_devices_json_valid() {
  printf '%s' "${DEVICES_JSON:-}" | python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except Exception:
    raise SystemExit(1)
raise SystemExit(0 if isinstance(data, dict) and isinstance(data.get("devices"), dict) else 1)
'
}

# linux_device_info <name>: print "<count><TAB><comma-ids>" for exact-name
# matches in $LINUX_DEVICES_OUT (JSON when possible, plain text fallback).
# count > 1 means pre-existing duplicates; callers must not guess.
linux_device_info() {
  printf '%s' "${LINUX_DEVICES_OUT:-}" | python3 -c '
import json
import re
import sys

target = sys.argv[1]
text = sys.stdin.read()
matches = []

def walk(node):
    if isinstance(node, dict):
        if node.get("name") == target:
            matches.append(node)
        for value in node.values():
            walk(value)
    elif isinstance(node, list):
        for item in node:
            walk(item)

try:
    walk(json.loads(text))
except Exception:
    count = len(re.findall(r"(?<![A-Za-z0-9._-])" + re.escape(target) + r"(?![A-Za-z0-9._-])", text))
    matches = [{} for _ in range(count)]

ids = []
for match in matches:
    ident = match.get("udid") or match.get("id") or match.get("name") or ""
    if ident:
        ids.append(str(ident))
print("\t".join([str(len(matches)), ",".join(ids)]))
' "${1}"
}

linux_device_exists() {
  local info=""
  info="$(linux_device_info "${1}")"
  if [ "$(printf '%s' "${info}" | cut -f 1)" != "0" ]; then
    echo yes
  else
    echo no
  fi
}

# linux_runtime_downloaded <build>: print yes/no from $LINUX_RUNTIMES_OUT.
# `simbox native runtime list` is the x86sim catalog: a build being listed
# does NOT mean it is downloaded. JSON rows must match the build AND carry
# downloaded==true; the text table must show LOCAL yes for that build row.
linux_runtime_downloaded() {
  printf '%s' "${LINUX_RUNTIMES_OUT:-}" | python3 -c '
import json
import re
import sys

target = sys.argv[1]
text = sys.stdin.read()
downloaded = False

try:
    doc = json.loads(text)
except Exception:
    doc = None

if doc is not None:
    rows = []

    def walk(node):
        if isinstance(node, dict):
            if node.get("build") == target:
                rows.append(node)
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(doc)
    downloaded = any(row.get("downloaded") is True for row in rows)
else:
    for line in text.splitlines():
        tokens = line.split()
        if not tokens or tokens[0] != target:
            continue
        # Text columns: BUILD VERSION PLAT SIZE GB LOCAL NAME...
        if len(tokens) > 5 and tokens[5] == "yes":
            downloaded = True
        elif re.search(r"\bGB\s+yes\b", line):
            downloaded = True

print("yes" if downloaded else "no")
' "${1}"
}

# png_valid <path>: true iff the file is non-empty and starts with the PNG
# signature. NOTE: this proves a valid PNG frame was captured, NOT that
# SpringBoard is ready -- an Apple-logo-only frame is a valid PNG.
png_valid() {
  local path="$1"
  local sig=""
  [ -s "${path}" ] || return 1
  sig="$(head -c 8 "${path}" 2>/dev/null | od -An -tx1 | tr -d ' \n')"
  [ "${sig}" = "89504e470d0a1a0a" ]
}

# screenshot_darwin <udid> <is_duo> <path>
# Retry the screenshot a few times requiring a non-empty PNG-signature
# file, instead of trusting `bootstatus` alone: a fresh ProMax can show
# only the Apple logo for seconds after bootstatus finishes, and a Duo
# can report "Data Migration Failed" yet boot with a working UI. A valid
# PNG still does not prove SpringBoard is ready (logo frames are valid
# PNGs); callers record failure and continue to the next device.
screenshot_darwin() {
  local udid="$1"
  local is_duo="$2"
  local out_path="$3"
  local attempt=1
  local max_attempts=6

  if [ "${DRY_RUN}" -eq 1 ]; then
    if [ "${is_duo}" -eq 1 ]; then
      # Plain `simctl io <udid> screenshot` fails on Duo (exit 22, "Cannot
      # choose between 2 displays"); --display=1 is the cover display
      # (1398x2034). The inner display is the second screen.
      print_cmd xcrun simctl io "${udid}" screenshot --display=1 "${out_path}"
    else
      print_cmd xcrun simctl io "${udid}" screenshot "${out_path}"
    fi
    return 0
  fi

  while [ "${attempt}" -le "${max_attempts}" ]; do
    if [ "${is_duo}" -eq 1 ]; then
      if xcrun simctl io "${udid}" screenshot --display=1 "${out_path}" 2>/dev/null && png_valid "${out_path}"; then
        return 0
      fi
    else
      if xcrun simctl io "${udid}" screenshot "${out_path}" 2>/dev/null && png_valid "${out_path}"; then
        return 0
      fi
    fi
    echo "screenshot attempt ${attempt}/${max_attempts} not a valid PNG yet: ${out_path}"
    attempt=$((attempt + 1))
    if [ "${attempt}" -le "${max_attempts}" ]; then
      sleep 3
    fi
  done
  echo "warning: screenshot still not a valid PNG after ${max_attempts} attempts: ${out_path}" >&2
  return 1
}

# screenshot_linux <name> <is_duo> <path>
# Non-Duo writes <path> itself. Duo --dual does NOT write <path>; it
# writes "<stem>-folded.png" and "<stem>-unfolded.png" next to it, and
# both suffixed files must be valid PNGs.
screenshot_linux() {
  local name="$1"
  local is_duo="$2"
  local out_path="$3"
  local attempt=1
  local max_attempts=6
  local stem_path="${out_path%.png}"
  local folded_path="${stem_path}-folded.png"
  local unfolded_path="${stem_path}-unfolded.png"

  if [ "${DRY_RUN}" -eq 1 ]; then
    if [ "${is_duo}" -eq 1 ]; then
      print_cmd simbox native screenshot "${name}" --out "${out_path}" --dual
    else
      print_cmd simbox native screenshot "${name}" --out "${out_path}"
    fi
    return 0
  fi

  while [ "${attempt}" -le "${max_attempts}" ]; do
    if [ "${is_duo}" -eq 1 ]; then
      if simbox native screenshot "${name}" --out "${out_path}" --dual && png_valid "${folded_path}" && png_valid "${unfolded_path}"; then
        return 0
      fi
    else
      if simbox native screenshot "${name}" --out "${out_path}" && png_valid "${out_path}"; then
        return 0
      fi
    fi
    echo "screenshot attempt ${attempt}/${max_attempts} not a valid PNG yet: ${out_path}"
    attempt=$((attempt + 1))
    if [ "${attempt}" -le "${max_attempts}" ]; then
      sleep 3
    fi
  done
  echo "warning: screenshot still not a valid PNG after ${max_attempts} attempts: ${out_path}" >&2
  return 1
}

is_duo_for() {
  if [ "${1}" = "iphone-duo" ]; then
    echo 1
  else
    echo 0
  fi
}

# --- Darwin path: native simctl (never downloads anything) -------------------
fork_darwin() {
  if [ "${FETCH_RUNTIMES}" -eq 1 ]; then
    echo "warning: --fetch-runtimes is ignored on Darwin; macOS never downloads anything (install runtimes via your own Xcode)" >&2
  fi
  # Preflight: both runtime IDs must already be installed via the user's
  # own Xcode. This script never downloads runtimes on macOS.
  local runtimes_out=""
  runtimes_out="$(xcrun simctl list runtimes 2>/dev/null || true)"
  local build runtime_id
  while IFS="$(printf '\t')" read -r build runtime_id; do
    [ -n "${build}" ] || continue
    case "${runtimes_out}" in
      *"${runtime_id}"*)
        echo "runtime present: ${build} (${runtime_id})"
        ;;
      *)
        preflight_fail "missing runtime ${build} (${runtime_id}). Install it with your own Xcode 27.2 (Xcode > Settings > Components, or Apple's runtime downloads), then confirm with: xcrun simctl list runtimes"
        ;;
    esac
  done <<< "${RUNTIMES_TSV}"

  # Snapshot existing devices once (read-only, also in --dry-run).
  # Fail closed: an empty/unparseable device list in a real run aborts
  # (creating blind risks duplicate UDIDs); --dry-run only warns.
  DEVICES_JSON="$(xcrun simctl list devices -j 2>/dev/null || true)"
  if ! mac_devices_json_valid; then
    preflight_fail "could not read/parse 'xcrun simctl list devices -j' (empty or invalid JSON); refusing to guess device existence because simctl create duplicates names -- fix simctl/Xcode and re-run"
    DEVICES_JSON='{"devices":{}}'
  fi

  local boot_udids=()
  local boot_states=()
  local boot_kinds=()
  local boot_linux_names=()
  local i udid count dup_udids
  for i in "${!MAC_NAME_ARR[@]}"; do
    local name="${MAC_NAME_ARR[$i]}"
    count="$(mac_lookup_count "${name}")"
    if [ "${count}" -gt 1 ]; then
      dup_udids="$(mac_lookup_udids "${name}")"
      preflight_fail "found ${count} devices with exact name '${name}' (UDIDs: ${dup_udids}); resolve duplicates manually (e.g. xcrun simctl delete <udid>) before re-running -- refusing to guess which one is the snapshot device"
      count=1
    fi
    udid="$(mac_lookup_udid "${name}")"
    if [ -n "${udid}" ]; then
      echo "exists, skipping create: ${name} (${udid})"
    else
      if [ "${DRY_RUN}" -eq 1 ]; then
        print_cmd xcrun simctl create "${name}" "${DEVTYPE_ARR[$i]}" "${RUNTIME_ID_ARR[$i]}"
        udid="<udid-from-create>"
      else
        print_cmd xcrun simctl create "${name}" "${DEVTYPE_ARR[$i]}" "${RUNTIME_ID_ARR[$i]}"
        local create_out=""
        create_out="$(xcrun simctl create "${name}" "${DEVTYPE_ARR[$i]}" "${RUNTIME_ID_ARR[$i]}")"
        udid="$(printf '%s\n' "${create_out}" | head -n 1 | tr -d '[:space:]')"
        [ -n "${udid}" ] || fail "simctl create returned no UDID for: ${name}"
        echo "created: ${name} (${udid})"
      fi
    fi
    boot_udids+=("${udid}")
    # State from the fork-start snapshot; newly created devices are not in
    # it and are Shutdown by construction.
    boot_states+=("$(mac_lookup_state "${name}")")
    boot_kinds+=("${KIND_ARR[$i]}")
    boot_linux_names+=("${LINUX_NAME_ARR[$i]}")
  done

  if [ "${BOOT}" -eq 1 ]; then
    run_cmd mkdir -p "${OUT_DIR}"
    local j
    for j in "${!boot_udids[@]}"; do
      # Skip boot when the state snapshot already says Booted (`simctl
      # boot` on an already-booted device errors). Do not trust
      # `simctl bootstatus` alone either (see screenshot_darwin).
      if [ "${boot_states[$j]}" = "Booted" ]; then
        echo "already booted, skipping boot: ${MAC_NAME_ARR[$j]} (${boot_udids[$j]})"
      else
        echo "booting: ${MAC_NAME_ARR[$j]} (${boot_udids[$j]})"
        if ! run_cmd xcrun simctl boot "${boot_udids[$j]}"; then
          echo "warning: boot failed for ${MAC_NAME_ARR[$j]} (${boot_udids[$j]}); recording failure and continuing" >&2
          BOOT_FAILURES=$((BOOT_FAILURES + 1))
          continue
        fi
      fi
      if ! screenshot_darwin "${boot_udids[$j]}" "$(is_duo_for "${boot_kinds[$j]}")" "${OUT_DIR}/${boot_linux_names[$j]}.png"; then
        echo "warning: screenshot failed for ${MAC_NAME_ARR[$j]}; recording failure and continuing" >&2
        BOOT_FAILURES=$((BOOT_FAILURES + 1))
      fi
    done
  fi
}

# --- Linux path: simbox native (x86_64 only) ---------------------------------
fork_linux() {
  local host_arch=""
  host_arch="$(uname -m)"
  if [ "${host_arch}" != "x86_64" ]; then
    preflight_fail "simbox native is Linux x86_64 only; this host is ${host_arch}. On macOS use the native simctl path instead."
  fi

  # Python >= 3.12 is required by simbox.
  local py_major="" py_minor=""
  py_major="$(python3 -c 'import sys; print(sys.version_info[0])' 2>/dev/null || echo 0)"
  py_minor="$(python3 -c 'import sys; print(sys.version_info[1])' 2>/dev/null || echo 0)"
  if [ "${py_major:-0}" -lt 3 ] || { [ "${py_major}" -eq 3 ] && [ "${py_minor:-0}" -lt 12 ]; }; then
    preflight_fail "Python >= 3.12 is required for simbox; found Python ${py_major}.${py_minor}. Use a Python 3.12+ interpreter/venv for simbox."
  fi

  if ! command -v simbox >/dev/null 2>&1; then
    preflight_fail "simbox is not on PATH. Install it and the x86sim engine, then supply your own Xcode (this script never downloads Xcode itself):
  git clone https://github.com/anshpay/simbox.git && cd simbox && pip install -e .
    (pin the clone to a commit/tag for reproducibility; unpinned upstream is an open question)
  simbox engine install --backend x86sim
  simbox native setup-xcode --xip <path-to-your-Xcode.xip>
    (exactly one of --xip/--pkg/--xcode-app/--from-vm; do NOT use --no-3d-models or iPhone Duo breaks)"
  fi

  # Disk guard hint: each runtime fetch needs a 38 GiB base floor
  # (45 GiB conservative if catalog size unavailable) in simbox code;
  # budget 76 GiB for both builds (90 GiB conservative) plus per-device
  # disk on top. NOTE: this probes only the cwd filesystem (df -Pk .),
  # not the x86sim data directory where runtimes/devices actually live.
  local avail_kib="" avail_gib=""
  avail_kib="$(df -Pk . 2>/dev/null | awk 'NR==2 {print $4}' || true)"
  if [ -n "${avail_kib}" ]; then
    avail_gib=$((avail_kib / 1024 / 1024))
    echo "disk: ${avail_gib} GiB free on cwd filesystem (hint only -- probes cwd, not the x86sim data dir; keep >= 38 GiB base floor (45 GiB conservative if catalog size unavailable) per runtime fetch, >= 76 GiB for both builds, plus per-device disk)"
    if [ "${avail_gib}" -lt 76 ]; then
      echo "warning: less than 76 GiB free on cwd filesystem; the two runtime fetches may not both fit in the x86sim data dir" >&2
    fi
  fi
  echo "ram note: 2 Pro Max + 2 Duo idle is ~15.5 GiB RAM on Linux; boot on demand, use 'simbox native boot <name> --wait-slot <seconds>', or freeze/thaw instead of booting all four at once on small hosts"
  echo "xcode note: run once (user-supplied Xcode only): simbox native setup-xcode --xip <your Xcode.xip>  (never --no-3d-models)"

  # Runtime preflight/fetch. Fetching is opt-in (--fetch-runtimes) and is
  # the ONLY download this script can trigger, on Linux only, from Apple.
  # Presence in the x86sim catalog from `simbox native runtime list` is
  # NOT enough: require downloaded==true (JSON) / LOCAL yes (text).
  LINUX_RUNTIMES_OUT=""
  if command -v simbox >/dev/null 2>&1; then
    LINUX_RUNTIMES_OUT="$(simbox native runtime list --json 2>/dev/null || true)"
    if [ -z "${LINUX_RUNTIMES_OUT}" ]; then
      LINUX_RUNTIMES_OUT="$(simbox native runtime list 2>/dev/null || true)"
    fi
  fi
  local build runtime_id downloaded
  while IFS="$(printf '\t')" read -r build runtime_id; do
    [ -n "${build}" ] || continue
    downloaded="$(linux_runtime_downloaded "${build}")"
    if [ "${downloaded}" = "yes" ]; then
      echo "runtime downloaded: ${build}"
    else
      if [ "${FETCH_RUNTIMES}" -eq 1 ]; then
        run_cmd simbox native runtime fetch "${build}"
      else
        print_cmd simbox native runtime fetch "${build}"
        preflight_fail "runtime ${build} is not downloaded (catalog listing alone does not count; need downloaded==true / LOCAL yes from 'simbox native runtime list'). Fetch it yourself (no Apple ID needed; ~8.3 GB download, 38 GiB base floor (45 GiB conservative if catalog size unavailable) free per fetch): simbox native runtime fetch ${build}  -- or re-run this script with --fetch-runtimes"
      fi
    fi
  done <<< "${RUNTIMES_TSV}"

  # Snapshot existing devices once (read-only, also in --dry-run).
  # Fail closed: an empty device list in a real run aborts rather than
  # guessing (creating blind risks duplicates); --dry-run only warns.
  LINUX_DEVICES_OUT=""
  if command -v simbox >/dev/null 2>&1; then
    LINUX_DEVICES_OUT="$(simbox native devices --json 2>/dev/null || simbox native devices 2>/dev/null || true)"
  fi
  if [ -z "${LINUX_DEVICES_OUT}" ]; then
    preflight_fail "could not read 'simbox native devices' (empty output); refusing to guess device existence -- fix simbox and re-run"
  fi

  local boot_names=()
  local boot_kinds=()
  local boot_linux_names=()
  local i info count dup_ids
  for i in "${!LINUX_NAME_ARR[@]}"; do
    local name="${LINUX_NAME_ARR[$i]}"
    info="$(linux_device_info "${name}")"
    count="$(printf '%s' "${info}" | cut -f 1)"
    dup_ids="$(printf '%s' "${info}" | cut -f 2)"
    if [ "${count}" -gt 1 ]; then
      preflight_fail "found ${count} devices with exact name '${name}' (ids: ${dup_ids:-unknown}); resolve duplicates manually before re-running -- refusing to guess which one is the snapshot device"
      count=1
    fi
    if [ "${count}" -ge 1 ]; then
      echo "exists, skipping create: ${name}"
    else
      run_cmd simbox native create "${name}" --preset "${PRESET_ARR[$i]}" --gpu auto
    fi
    boot_names+=("${name}")
    boot_kinds+=("${KIND_ARR[$i]}")
    boot_linux_names+=("${LINUX_NAME_ARR[$i]}")
  done

  if [ "${BOOT}" -eq 1 ]; then
    run_cmd mkdir -p "${OUT_DIR}"
    local j
    for j in "${!boot_names[@]}"; do
      echo "booting: ${boot_names[$j]}"
      if ! run_cmd simbox native boot "${boot_names[$j]}"; then
        echo "warning: boot failed for ${boot_names[$j]}; recording failure and continuing" >&2
        BOOT_FAILURES=$((BOOT_FAILURES + 1))
        continue
      fi
      if ! screenshot_linux "${boot_names[$j]}" "$(is_duo_for "${boot_kinds[$j]}")" "${OUT_DIR}/${boot_linux_names[$j]}.png"; then
        echo "warning: screenshot failed for ${boot_names[$j]}; recording failure and continuing" >&2
        BOOT_FAILURES=$((BOOT_FAILURES + 1))
      fi
    done
  fi
}

case "${PLATFORM}" in
  Darwin)
    fork_darwin
    ;;
  Linux)
    fork_linux
    ;;
  *)
    fail "unsupported platform '${PLATFORM}'; expected Darwin (native simctl) or Linux x86_64 (simbox native)"
    ;;
esac

if [ "${BOOT_FAILURES}" -gt 0 ]; then
  fail "--boot incomplete: ${BOOT_FAILURES} device(s) failed to boot and/or produce a valid PNG screenshot (all devices were attempted). A valid PNG does not by itself prove SpringBoard is ready -- inspect the screenshots in ${OUT_DIR} manually."
fi

echo "done: snapshot ${SPEC} forked (2x Pro Max + 2x Duo; existing devices were reused, not duplicated)"
if [ "${DRY_RUN}" -eq 1 ]; then
  echo "dry-run: no devices were created"
fi
