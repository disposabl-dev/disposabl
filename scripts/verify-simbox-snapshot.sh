#!/usr/bin/env bash
# Verify the named snapshot spec's 4 devices exist locally, with state/UDID.
#
#   Darwin: `xcrun simctl list devices -j` filtered by the exact spec names,
#           plus `xcrun simctl list runtimes` for both runtime IDs.
#   Linux:  `simbox native devices --json` (fallback: plain text) filtered
#           by the exact simbox instance names, plus
#           `simbox native runtime list` (a catalog listing alone does not
#           count: each build must be downloaded==true / LOCAL yes).
#
# Exits 1 if any spec device or runtime is missing, or if any exact name
# matches >1 device (duplicate). Read-only: creates nothing.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/verify-simbox-snapshot.sh [options]

List the 4 snapshot devices from the spec with state/UDID (macOS) or
state/name (Linux), plus per-build runtime presence (Linux: downloaded,
not merely catalog-listed). Exits 1 if any device/runtime is missing or
any exact name matches more than one device.

Options:
  --spec <path>      Snapshot spec JSON (default: repo spec).
  --prefix <prefix>  Match names as rewritten by fork --prefix.
  -h, --help         Show this help.
EOF
}

SPEC=""
PREFIX=""

while [ "$#" -gt 0 ]; do
  case "$1" in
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

fail() {
  echo "error: $*" >&2
  exit 1
}

command -v python3 >/dev/null 2>&1 || fail "python3 is required (used only to parse JSON)"
[ -f "${SPEC}" ] || fail "spec not found: ${SPEC}"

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
    print("\t".join(fields))
PY
)" || fail "could not parse spec: ${SPEC}"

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

while IFS="$(printf '\t')" read -r kind index mac_name linux_name _preset _devtype _runtime_id _runtime_build; do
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
  KIND_ARR+=("${kind}")
  INDEX_ARR+=("${index}")
  MAC_NAME_ARR+=("${effective_mac}")
  LINUX_NAME_ARR+=("${effective_linux}")
done <<< "${DEVICES_TSV}"

echo "snapshot: ${SPEC}"
echo "platform: $(uname -s)"

# linux_runtime_downloaded <build>: print yes/no from $LINUX_RUNTIMES_OUT.
# JSON rows must match the build AND carry downloaded==true; the text
# table must show LOCAL yes for that build row. Catalog presence alone
# (build listed, downloaded false / LOCAL no) does NOT count.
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
        if len(tokens) > 5 and tokens[5] == "yes":
            downloaded = True
        elif re.search(r"\bGB\s+yes\b", line):
            downloaded = True

print("yes" if downloaded else "no")
' "${1}"
}

verify_darwin() {
  echo "== runtimes =="
  local runtimes_out=""
  runtimes_out="$(xcrun simctl list runtimes 2>/dev/null || true)"
  # Grep pattern built from the spec runtimes (builds + runtime ids),
  # never hardcoded here.
  local grep_pat="" g_build g_runtime_id
  while IFS="$(printf '\t')" read -r g_build g_runtime_id; do
    [ -n "${g_build}" ] || continue
    if [ -n "${grep_pat}" ]; then
      grep_pat="${grep_pat}|${g_build}|${g_runtime_id}"
    else
      grep_pat="${g_build}|${g_runtime_id}"
    fi
  done <<< "${RUNTIMES_TSV}"
  if [ -n "${runtimes_out}" ] && [ -n "${grep_pat}" ]; then
    printf '%s\n' "${runtimes_out}" | grep -E "${grep_pat}" || true
  fi
  local build runtime_id missing_runtime=0
  while IFS="$(printf '\t')" read -r build runtime_id; do
    [ -n "${build}" ] || continue
    case "${runtimes_out}" in
      *"${runtime_id}"*)
        echo "runtime present: ${build} (${runtime_id})"
        ;;
      *)
        echo "runtime MISSING: ${build} (${runtime_id})"
        missing_runtime=1
        ;;
    esac
  done <<< "${RUNTIMES_TSV}"

  echo "== devices =="
  local devices_json=""
  devices_json="$(xcrun simctl list devices -j 2>/dev/null || true)"
  local missing=0
  local duplicate=0
  local i
  for i in "${!MAC_NAME_ARR[@]}"; do
    local name="${MAC_NAME_ARR[$i]}"
    local rows=""
    rows="$(printf '%s' "${devices_json}" | python3 -c '
import json
import sys

target = sys.argv[1]
try:
    data = json.load(sys.stdin)
except Exception:
    data = {}
for runtime_id, devices in data.get("devices", {}).items():
    for dev in devices:
        if dev.get("name") == target:
            devtype = dev.get("deviceTypeName") or dev.get("deviceTypeIdentifier") or "-"
            print("\t".join([
                dev.get("udid", "-"),
                dev.get("state", "-"),
                devtype,
                runtime_id,
            ]))
' "${name}")"
    if [ -n "${rows}" ]; then
      local match_count=""
      match_count="$(printf '%s\n' "${rows}" | grep -c .)"
      if [ "${match_count}" -gt 1 ]; then
        duplicate=1
      fi
      local udid state devtype runtime_seen
      while IFS="$(printf '\t')" read -r udid state devtype runtime_seen; do
        [ -n "${udid}" ] || continue
        if [ "${match_count}" -gt 1 ]; then
          printf '%s\t%s\t%s\t%s\t%s\t%s\n' "DUPLICATE(${match_count})" "${name}" "${state}" "${udid}" "${devtype}" "${runtime_seen}"
        else
          printf '%s\t%s\t%s\t%s\t%s\t%s\n' "FOUND" "${name}" "${state}" "${udid}" "${devtype}" "${runtime_seen}"
        fi
      done <<< "${rows}"
    else
      printf '%s\t%s\n' "MISSING" "${name}"
      missing=1
    fi
  done

  if [ "${missing}" -ne 0 ] || [ "${missing_runtime}" -ne 0 ] || [ "${duplicate}" -ne 0 ]; then
    echo "verify: FAIL (missing/duplicate device or missing runtime above)" >&2
    exit 1
  fi
  echo "verify: PASS (4/4 devices present, no duplicates; UDIDs discovered above, never hardcoded)"
}

verify_linux() {
  echo "== runtimes =="
  local missing_runtime=0
  LINUX_RUNTIMES_OUT=""
  if command -v simbox >/dev/null 2>&1; then
    LINUX_RUNTIMES_OUT="$(simbox native runtime list --json 2>/dev/null || true)"
    if [ -z "${LINUX_RUNTIMES_OUT}" ]; then
      LINUX_RUNTIMES_OUT="$(simbox native runtime list 2>/dev/null || true)"
    fi
  else
    echo "simbox not on PATH; install with: git clone https://github.com/anshpay/simbox.git && cd simbox && pip install -e . (pin the clone to a commit/tag for reproducibility)"
  fi
  # Catalog presence does not count: require downloaded per build, and
  # fail on missing runtime exactly like the Darwin path.
  local v_build v_runtime_id v_downloaded
  while IFS="$(printf '\t')" read -r v_build v_runtime_id; do
    [ -n "${v_build}" ] || continue
    v_downloaded="$(linux_runtime_downloaded "${v_build}")"
    if [ "${v_downloaded}" = "yes" ]; then
      echo "runtime downloaded: ${v_build} (${v_runtime_id})"
    else
      echo "runtime MISSING/not downloaded: ${v_build} (${v_runtime_id}); fetch with: simbox native runtime fetch ${v_build}"
      missing_runtime=1
    fi
  done <<< "${RUNTIMES_TSV}"

  echo "== devices =="
  local devices_out=""
  if command -v simbox >/dev/null 2>&1; then
    devices_out="$(simbox native devices --json 2>/dev/null || simbox native devices 2>/dev/null || true)"
  fi

  local missing=0
  local duplicate=0
  local i
  for i in "${!LINUX_NAME_ARR[@]}"; do
    local name="${LINUX_NAME_ARR[$i]}"
    local rows=""
    rows="$(printf '%s' "${devices_out}" | python3 -c '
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
    matches = []

emitted = False
for match in matches:
    state = match.get("state") or match.get("status") or "-"
    ident = match.get("udid") or match.get("id") or match.get("name") or "-"
    print("\t".join([str(state), str(ident)]))
    emitted = True

if not emitted and re.search(r"(?<![A-Za-z0-9._-])" + re.escape(target) + r"(?![A-Za-z0-9._-])", text):
    occurrences = len(re.findall(r"(?<![A-Za-z0-9._-])" + re.escape(target) + r"(?![A-Za-z0-9._-])", text))
    for _ in range(max(occurrences, 1)):
        print("\t".join(["present (text listing)", target]))
' "${name}")"
    if [ -n "${rows}" ]; then
      local match_count=""
      match_count="$(printf '%s\n' "${rows}" | grep -c .)"
      if [ "${match_count}" -gt 1 ]; then
        duplicate=1
      fi
      local state ident
      while IFS="$(printf '\t')" read -r state ident; do
        [ -n "${state}" ] || continue
        if [ "${match_count}" -gt 1 ]; then
          printf '%s\t%s\t%s\t%s\n' "DUPLICATE(${match_count})" "${name}" "${state}" "${ident}"
        else
          printf '%s\t%s\t%s\t%s\n' "FOUND" "${name}" "${state}" "${ident}"
        fi
      done <<< "${rows}"
    else
      printf '%s\t%s\n' "MISSING" "${name}"
      missing=1
    fi
  done

  if [ "${missing}" -ne 0 ] || [ "${missing_runtime}" -ne 0 ] || [ "${duplicate}" -ne 0 ]; then
    echo "verify: FAIL (missing/duplicate device or not-downloaded runtime above; if simbox is not installed yet this is expected)" >&2
    exit 1
  fi
  echo "verify: PASS (4/4 devices present, no duplicates; both runtimes downloaded)"
}

case "$(uname -s)" in
  Darwin)
    verify_darwin
    ;;
  Linux)
    verify_linux
    ;;
  *)
    echo "spec devices (unsupported platform '$(uname -s)'; install simbox on Linux x86_64 or use macOS simctl):"
    for i in "${!MAC_NAME_ARR[@]}"; do
      printf '%s\t%s\n' "${MAC_NAME_ARR[$i]}" "${LINUX_NAME_ARR[$i]}"
    done
    exit 1
    ;;
esac
