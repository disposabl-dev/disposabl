#!/usr/bin/env bash
# Host-side lifecycle helper for Boat `large` (8 vCPU, 16 GB RAM) sandboxes
# running 2 background Android emulators with Quick Boot snapshots.
#
# Prerequisites:
#   - `boat` CLI installed (`curl -fsSL https://boat.dev/install | sh`) and logged in (`boat login`)
#   - `jq` installed
#   - Boat $100+ plan (required for `--type large` and saved snapshots)
#
# Quick start:
#   1. Bake the reusable Boat saved snapshot once (takes ~2-3 min):
#        scripts/boat/android-sandbox.sh build-template android-dual-emu
#   2. Create any named 8vCPU/16GB sandbox from the snapshot (shell ready in ~3-5s;
#      2 emulators auto-warm in background via systemd in ~5-25s):
#        scripts/boat/android-sandbox.sh create my-android-dev
#   3. Resume after >10 min cold stop (shell ready in ~3-5s; emulators auto-warm in background):
#        scripts/boat/android-sandbox.sh resume my-android-dev

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SETUP_FILE="${SETUP_FILE:-$SCRIPT_DIR/setup-android-emulators.sh}"
DEFAULT_TEMPLATE="${BOAT_ANDROID_TEMPLATE:-android-dual-emu}"
MACHINE_TYPE="${BOAT_MACHINE_TYPE:-large}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: required command '$1' not found in PATH." >&2
    exit 1
  fi
}

usage() {
  cat <<'EOF'
Usage:
  android-sandbox.sh build-template [template-name] [--env KEY=VALUE ...]
      Build a clean Boat saved snapshot on a `large` (8 vCPU, 16 GB RAM) sandbox
      with Android SDK, 2 AVDs (emu1/emu2), pre-baked Quick Boot snapshots, and
      enabled systemd units. Deletes the temporary builder sandbox when done.

  android-sandbox.sh create <sandbox-name> [options]
      Create a named `large` (8 vCPU, 16 GB RAM) sandbox.
      Options:
        --from <template>     Use a specific Boat saved snapshot (default: auto-detect `android-dual-emu`)
        --fresh               Skip saved snapshot and run --setup-file directly on a fresh sandbox
        --ttl <seconds>       Auto-stop TTL in seconds (default: Boat default 3600)
        --no-auto-stop        Disable auto-stop
        --env KEY=VALUE       Pass environment variable(s) to the sandbox (repeatable)
        --wait-emulators      Wait until both emulators are booted before exiting (default: non-blocking)

  android-sandbox.sh resume <name-or-id> [--ttl <seconds> | --no-auto-stop] [--wait-emulators]
      Resume a stopped sandbox by name or bx_... ID. Returns as soon as the shell
      is ready while systemd boots both emulators in the background on cold-resume.

  android-sandbox.sh stop <name-or-id> [--wait]
      Stop a running sandbox (triggers ~/.boat/pre-stop guest+host sync).

  android-sandbox.sh status <name-or-id>
      Show Boat sandbox state, systemd service status, and `adb devices`.

  android-sandbox.sh wait <name-or-id> [timeout-seconds]
      Wait until both emulator-5554 and emulator-5556 report booted via `wait-for-emulators`.
EOF
}

resolve_sandbox_id() {
  local target="$1"
  if [[ "$target" == bx_* ]]; then
    printf '%s\n' "$target"
    return 0
  fi

  local id
  id=$(boat list --all --json | jq -r --arg name "$target" '
    (if type == "array" then . else (.sandboxes // .items // []) end)
    | map(select(.name == $name))
    | first
    | .id // empty
  ')
  if [[ -z "$id" ]]; then
    echo "ERROR: No sandbox found with name '${target}'." >&2
    exit 1
  fi
  printf '%s\n' "$id"
}

saved_snapshot_exists() {
  local name="$1"
  local found
  found=$(boat snapshots --json 2>/dev/null | jq -r --arg name "$name" '
    (if type == "array" then . else (.named // .savedSnapshots // .templates // .snapshots // .items // []) end)
    | map(select((.name // "") == $name and ((.status // "ready") == "ready")))
    | length
  ' 2>/dev/null || echo "0")
  [[ "${found:-0}" -gt 0 ]]
}

wait_for_setup_file() {
  local id="$1"
  local setup_pid="${2:-}"

  # Customer-held-key mode emits `setup_started` with a process id
  if [[ -n "$setup_pid" ]]; then
    echo "Following setup process ${setup_pid} in ${id}..." >&2
    boat exec "$id" --attach "$setup_pid" >&2
    return $?
  fi

  echo "Waiting for --setup-file to complete in ${id}..." >&2
  while true; do
    local info status err
    info=$(boat info "$id" --json)
    status=$(jq -r '.sandbox.setupStatus // .setupStatus // ""' <<<"$info")
    case "$status" in
      done)
        echo "Setup completed in ${id}." >&2
        return 0
        ;;
      failed)
        err=$(jq -r '.sandbox.setupError // .setupError // "unknown error"' <<<"$info")
        echo "ERROR: Setup failed in ${id}: ${err}" >&2
        boat exec "$id" --timeout 30 "tail -n 80 ~/android-emu-setup.log 2>/dev/null || true" >&2 || true
        return 1
        ;;
      ""|pending|running)
        sleep 5
        ;;
      *)
        echo "Waiting (setupStatus=${status})..." >&2
        sleep 5
        ;;
    esac
  done
}

cmd_build_template() {
  local template_name="$DEFAULT_TEMPLATE"
  local extra_env=()

  if [[ $# -gt 0 && "$1" != --* ]]; then
    template_name="$1"
    shift
  fi
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --env|-e) extra_env+=(--env "$2"); shift 2 ;;
      *) echo "Unknown option for build-template: $1" >&2; exit 2 ;;
    esac
  done

  if [[ ! -f "$SETUP_FILE" ]]; then
    echo "ERROR: Setup file not found: $SETUP_FILE" >&2
    exit 1
  fi

  local builder_name="${template_name}-builder-$(date +%s)"
  echo "Creating temporary ${MACHINE_TYPE} (8 vCPU, 16 GB RAM) builder sandbox '${builder_name}'..." >&2

  local create_args=(
    new
    --name "$builder_name"
    --type "$MACHINE_TYPE"
    --ttl 3600
    --setup-file "$SETUP_FILE"
    --json
  )
  if [[ ${#extra_env[@]} -gt 0 ]]; then
    create_args+=("${extra_env[@]}")
  fi

  local out id setup_pid
  out=$(boat "${create_args[@]}")
  id=$(jq -r 'select(.event == "ready") | .id' <<<"$out" | tail -n 1)
  setup_pid=$(jq -r 'select(.event == "setup_started") | .pid // empty' <<<"$out" | tail -n 1)

  if [[ -z "$id" ]]; then
    echo "ERROR: Failed to create builder sandbox." >&2
    echo "$out" >&2
    exit 1
  fi
  echo "Builder sandbox ready: ${id}" >&2

  BUILDER_ID="$id"
  cleanup_builder() {
    if [[ -n "${BUILDER_ID:-}" ]]; then
      echo "Cleaning up temporary builder sandbox ${BUILDER_ID}..." >&2
      boat delete "$BUILDER_ID" --yes >/dev/null 2>&1 || true
      BUILDER_ID=""
    fi
  }
  trap cleanup_builder EXIT

  wait_for_setup_file "$id" "$setup_pid"

  echo "Verifying both emulators are responsive via Quick Boot..." >&2
  boat exec "$id" --timeout 120 "/usr/local/bin/wait-for-emulators --timeout 90 && adb devices" >&2

  echo "Quiescing emulators cleanly (keeping systemd units enabled) before snapshotting..." >&2
  boat exec "$id" --timeout 60 \
    "sudo systemctl stop android-emulator@1.service android-emulator@2.service && rm -rf ~/.android/avd/*.avd/*.lock && sync" >&2

  echo "Stopping builder sandbox ${id} for an atomic disk snapshot..." >&2
  boat stop "$id" >/dev/null
  while true; do
    local state
    state=$(boat info "$id" --json | jq -r '.sandbox.state // .state // ""')
    if [[ "$state" == "stopped" || "$state" == "archived" ]]; then
      break
    fi
    sleep 2
  done

  echo "Saving Boat saved snapshot '${template_name}'..." >&2
  boat snapshot "$id" "$template_name" >&2

  echo "Saved snapshot '${template_name}' is ready!" >&2
  echo "Create fast-booting named sandboxes with:" >&2
  echo "  $0 create <sandbox-name> --from ${template_name}" >&2
}

cmd_create() {
  if [[ $# -lt 1 || "$1" == --* ]]; then
    echo "ERROR: sandbox name is required." >&2
    usage >&2
    exit 2
  fi

  local sandbox_name="$1"
  shift

  local from_template=""
  local force_fresh=0
  local wait_emulators=0
  local ttl_flags=()
  local extra_env=()

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --from) from_template="$2"; shift 2 ;;
      --fresh) force_fresh=1; shift ;;
      --ttl) ttl_flags=(--ttl "$2"); shift 2 ;;
      --no-auto-stop) ttl_flags=(--no-auto-stop); shift ;;
      --env|-e) extra_env+=(--env "$2"); shift 2 ;;
      --wait-emulators) wait_emulators=1; shift ;;
      *) echo "Unknown option for create: $1" >&2; exit 2 ;;
    esac
  done

  local create_args=(
    new
    --name "$sandbox_name"
    --type "$MACHINE_TYPE"
    --json
  )
  if [[ ${#ttl_flags[@]} -gt 0 ]]; then
    create_args+=("${ttl_flags[@]}")
  fi
  if [[ ${#extra_env[@]} -gt 0 ]]; then
    create_args+=("${extra_env[@]}")
  fi

  if [[ "$force_fresh" -eq 0 ]]; then
    if [[ -n "$from_template" ]]; then
      create_args+=(--from "$from_template")
      echo "Creating '${sandbox_name}' (${MACHINE_TYPE}) from saved snapshot '${from_template}'..." >&2
    elif saved_snapshot_exists "$DEFAULT_TEMPLATE"; then
      create_args+=(--from "$DEFAULT_TEMPLATE")
      echo "Creating '${sandbox_name}' (${MACHINE_TYPE}) from saved snapshot '${DEFAULT_TEMPLATE}'..." >&2
    else
      create_args+=(--setup-file "$SETUP_FILE")
      echo "Saved snapshot '${DEFAULT_TEMPLATE}' not found; creating '${sandbox_name}' (${MACHINE_TYPE}) with --setup-file..." >&2
      echo "Tip: Run '$0 build-template ${DEFAULT_TEMPLATE}' once for near-instant future cold starts." >&2
    fi
  else
    create_args+=(--setup-file "$SETUP_FILE")
    echo "Creating fresh '${sandbox_name}' (${MACHINE_TYPE}) with --setup-file..." >&2
  fi

  local out id
  out=$(boat "${create_args[@]}")
  id=$(jq -r 'select(.event == "ready") | .id' <<<"$out" | tail -n 1)
  if [[ -z "$id" ]]; then
    echo "ERROR: Failed to create sandbox '${sandbox_name}'." >&2
    echo "$out" >&2
    exit 1
  fi

  echo "Sandbox '${sandbox_name}' is ready (shell available immediately; emulators warming in background): ${id}" >&2

  if [[ "$wait_emulators" -eq 1 ]]; then
    boat exec "$id" --timeout 180 "/usr/local/bin/wait-for-emulators --timeout 120" >&2
  fi

  printf '%s\n' "$id"
}

cmd_resume() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: sandbox name or ID is required." >&2
    exit 2
  fi

  local target="$1"
  shift

  local wait_emulators=0
  local resume_flags=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --ttl) resume_flags+=(--ttl "$2"); shift 2 ;;
      --no-auto-stop) resume_flags+=(--no-auto-stop); shift ;;
      --wait-emulators) wait_emulators=1; shift ;;
      *) echo "Unknown option for resume: $1" >&2; exit 2 ;;
    esac
  done

  local id
  id=$(resolve_sandbox_id "$target")

  echo "Resuming sandbox ${id} (${target})..." >&2
  if [[ ${#resume_flags[@]} -gt 0 ]]; then
    boat resume "$id" "${resume_flags[@]}" >&2
  else
    boat resume "$id" >&2
  fi

  echo "Sandbox ${id} shell is ready (systemd warms emulators in background if cold-resumed)." >&2

  if [[ "$wait_emulators" -eq 1 ]]; then
    boat exec "$id" --timeout 180 "/usr/local/bin/wait-for-emulators --timeout 90" >&2
  fi

  printf '%s\n' "$id"
}

cmd_stop() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: sandbox name or ID is required." >&2
    exit 2
  fi
  local target="$1"
  shift
  local wait_stop=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --wait) wait_stop=1; shift ;;
      *) echo "Unknown option for stop: $1" >&2; exit 2 ;;
    esac
  done

  local id
  id=$(resolve_sandbox_id "$target")
  boat stop "$id"

  if [[ "$wait_stop" -eq 1 ]]; then
    while true; do
      local state
      state=$(boat info "$id" --json | jq -r '.sandbox.state // .state // ""')
      if [[ "$state" == "stopped" || "$state" == "archived" ]]; then
        echo "Sandbox ${id} stopped."
        break
      fi
      sleep 2
    done
  fi
}

cmd_status() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: sandbox name or ID is required." >&2
    exit 2
  fi
  local id
  id=$(resolve_sandbox_id "$1")
  boat info "$id"
  boat exec "$id" --timeout 30 '
    echo "--- systemd ---"
    systemctl is-active adb-server.service android-emulator@1.service android-emulator@2.service || true
    echo "--- adb devices ---"
    adb devices || true
  ' || true
}

cmd_wait() {
  if [[ $# -lt 1 ]]; then
    echo "ERROR: sandbox name or ID is required." >&2
    exit 2
  fi
  local id timeout_s
  id=$(resolve_sandbox_id "$1")
  timeout_s="${2:-90}"
  boat exec "$id" --timeout "$((timeout_s + 30))" "/usr/local/bin/wait-for-emulators --timeout ${timeout_s}"
}

main() {
  local cmd="${1:-}"
  if [[ -z "$cmd" || "$cmd" == "-h" || "$cmd" == "--help" ]]; then
    usage
    exit 0
  fi
  shift

  require_cmd boat
  require_cmd jq

  case "$cmd" in
    build-template) cmd_build_template "$@" ;;
    create) cmd_create "$@" ;;
    resume) cmd_resume "$@" ;;
    stop) cmd_stop "$@" ;;
    status) cmd_status "$@" ;;
    wait) cmd_wait "$@" ;;
    *)
      echo "Unknown command: $cmd" >&2
      usage >&2
      exit 2
      ;;
  esac
}

main "$@"
