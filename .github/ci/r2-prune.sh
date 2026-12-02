#!/usr/bin/env bash
# Manages versioned Cloudflare R2 caches and enforces strict per-platform retention (default: keep 2 versions).
#
# Layout under r2:${R2_BUCKET}/${R2_PREFIX}/:
#   current/<slot>.json                      -> {"slot":"...","version":"<ts>-<ref>","ref":"...","prefix":"versions/<slot>/<ver>"}
#   versions/<slot>/<YYYYMMDDHHMMSS>-<ref>/  -> immutable files for that slot version (max KEEP versions retained)
#
# Usage:
#   bash .github/ci/r2-prune.sh slot <slot> [keep=2]
#   bash .github/ci/r2-prune.sh all [--migrate] [keep=2]
set -euo pipefail

CMD=${1:?Expected slot|all}
shift || true

: "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_ENDPOINT:?}" "${R2_BUCKET:?}"
R2_PREFIX=${R2_PREFIX:-v2}
KNOWN_SLOTS=(common android ios macos linux windows macos-cache-ios macos-cache-macos game-web game-android game-ios game-macos game-linux game-windows macos-game-cache-ios macos-game-cache-macos)

r2_rclone() {
  RCLONE_CONFIG_R2_TYPE=s3 \
  RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  RCLONE_CONFIG_R2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  RCLONE_CONFIG_R2_ENDPOINT="$R2_ENDPOINT" \
  RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true \
  rclone "$@"
}

is_known_slot() {
  local s=$1 k
  for k in "${KNOWN_SLOTS[@]}"; do
    [[ "$k" == "$s" ]] && return 0
  done
  return 1
}

read_active_version() {
  local slot=$1 json
  json=$(r2_rclone cat "r2:${R2_BUCKET}/${R2_PREFIX}/current/${slot}.json" 2>/dev/null || true)
  [[ -n "$json" ]] || return 0
  jq -r '.version // empty' <<< "$json" 2>/dev/null || true
}

prune_slot() {
  local slot=$1 keep=${2:-2}
  [[ "$keep" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid keep count: $keep" >&2; exit 2; }
  local active versions_raw kept=() to_delete=() v
  active=$(read_active_version "$slot")
  versions_raw=$(r2_rclone lsf --dirs-only "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}" 2>/dev/null | sed 's:/$::' | sort -r || true)
  [[ -n "$versions_raw" ]] || { echo "r2-prune: ${slot}: no versioned directories yet"; return 0; }

  # Always retain the active version first, then fill remaining slots up to $keep with newest versions.
  if [[ -n "$active" ]] && grep -Fxq "$active" <<< "$versions_raw"; then
    kept+=("$active")
  fi
  while IFS= read -r v; do
    [[ -n "$v" ]] || continue
    if [[ "$v" == "$active" ]]; then
      continue
    fi
    if (( ${#kept[@]} < keep )); then
      kept+=("$v")
    else
      to_delete+=("$v")
    fi
  done <<< "$versions_raw"

  echo "r2-prune: ${slot}: keeping ${#kept[@]}/${keep} (${kept[*]:-none}), pruning ${#to_delete[@]}"
  for v in ${to_delete[@]+"${to_delete[@]}"}; do
    echo "  purging ${R2_PREFIX}/versions/${slot}/${v}"
    r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}/${v}"
  done
}

# Server-side move of legacy flat v2/ files into v2/versions/<slot>/<ver>/ + v2/current/<slot>.json (zero rebuilds)
migrate_legacy_slot() {
  local slot=$1
  local active
  active=$(read_active_version "$slot")
  if [[ -n "$active" ]]; then
    return 0
  fi

  local files=() src_prefix="" ref="legacy"
  case "$slot" in
    common)
      src_prefix=""
      files=(repack-kit-common.tar.zst web-tools.tar.zst) ;;
    android)
      src_prefix="bases/"
      files=(android-repack-base.apk base-AndroidManifest.xml android-base-extensions.json) ;;
    ios)
      src_prefix="bases/"
      files=(ios-repack-base.ipa ios-base-extensions.json) ;;
    macos)
      src_prefix="bases/"
      files=(macos-repack-base.tar.zst macos-base-extensions.json) ;;
    linux)
      src_prefix="bases/"
      files=(linux-repack-base.tar.zst) ;;
    windows)
      src_prefix="bases/"
      files=(windows-repack-base.tar.zst) ;;
    macos-cache-ios)
      src_prefix=""
      files=(macos-cache-ios.tar.zst macos-cache-ios.ref)
      ref=$(r2_rclone cat "r2:${R2_BUCKET}/${R2_PREFIX}/macos-cache-ios.ref" 2>/dev/null | tr -d '[:space:]' || echo "legacy") ;;
    macos-cache-macos)
      src_prefix=""
      files=(macos-cache-macos.tar.zst macos-cache-macos.ref)
      ref=$(r2_rclone cat "r2:${R2_BUCKET}/${R2_PREFIX}/macos-cache-macos.ref" 2>/dev/null | tr -d '[:space:]' || echo "legacy") ;;
    *) return 0 ;;
  esac

  local primary="${files[0]}"
  if ! r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}/${src_prefix}${primary}" 2>/dev/null | grep -q .; then
    return 0
  fi

  local ver
  ver="$(date -u +%Y%m%d%H%M%S)-${ref:0:10}"
  echo "r2-prune: migrating legacy ${slot} -> ${R2_PREFIX}/versions/${slot}/${ver}"
  local f
  for f in "${files[@]}"; do
    if r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}/${src_prefix}${f}" 2>/dev/null | grep -q .; then
      r2_rclone copyto --s3-disable-checksum \
        "r2:${R2_BUCKET}/${R2_PREFIX}/${src_prefix}${f}" \
        "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}/${ver}/${f}"
    fi
  done

  local tmp
  tmp=$(mktemp)
  jq -n --arg slot "$slot" --arg ver "$ver" --arg ref "$ref" --arg prefix "versions/${slot}/${ver}" \
    '{slot: $slot, version: $ver, ref: $ref, prefix: $prefix}' > "$tmp"
  r2_rclone copyto --s3-disable-checksum "$tmp" "r2:${R2_BUCKET}/${R2_PREFIX}/current/${slot}.json"
  rm -f "$tmp"

  # Only remove legacy flat copies after pointer is live
  for f in "${files[@]}"; do
    r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/${src_prefix}${f}" 2>/dev/null || true
  done
}

cleanup_legacy_and_orphans() {
  echo "r2-prune: auditing bucket root and ${R2_PREFIX}/ for stale/unreferenced objects..."

  # 1. Remove any stale top-level prefixes/files outside $R2_PREFIX (e.g. old v1/ or stray objects)
  local entry
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    local clean="${entry%/}"
    if [[ "$clean" == "$R2_PREFIX" ]]; then
      continue
    fi
    if [[ "$entry" == */ ]]; then
      echo "  purging stale top-level prefix: ${clean}/"
      r2_rclone purge "r2:${R2_BUCKET}/${clean}"
    else
      echo "  deleting stale top-level file: ${clean}"
      r2_rclone deletefile "r2:${R2_BUCKET}/${clean}"
    fi
  done < <(r2_rclone lsf "r2:${R2_BUCKET}" 2>/dev/null || true)

  # 2. Remove unknown slot directories under $R2_PREFIX/versions/
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    local slot="${entry%/}"
    if ! is_known_slot "$slot"; then
      echo "  purging unknown slot directory: ${R2_PREFIX}/versions/${slot}/"
      r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/versions/${slot}"
    fi
  done < <(r2_rclone lsf --dirs-only "r2:${R2_BUCKET}/${R2_PREFIX}/versions" 2>/dev/null || true)

  # 3. Remove unknown pointer files under $R2_PREFIX/current/
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    local slot="${entry%.json}"
    if [[ "$entry" != *.json ]] || ! is_known_slot "$slot"; then
      echo "  deleting unknown pointer file: ${R2_PREFIX}/current/${entry}"
      r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/current/${entry}"
    fi
  done < <(r2_rclone lsf --files-only "r2:${R2_BUCKET}/${R2_PREFIX}/current" 2>/dev/null || true)

  # 4. Remove any remaining legacy flat files under $R2_PREFIX/ (outside current/ and versions/) once their slot pointer exists
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    local clean="${entry%/}"
    if [[ "$clean" == "current" || "$clean" == "versions" ]]; then
      continue
    fi
    if [[ "$clean" == "bases" && "$entry" == */ ]]; then
      # Remove legacy bases/ files whose platform already has an active pointer
      local bf
      while IFS= read -r bf; do
        [[ -n "$bf" ]] || continue
        local target_slot=""
        case "$bf" in
          android-*|base-AndroidManifest.xml) target_slot="android" ;;
          ios-*) target_slot="ios" ;;
          macos-*) target_slot="macos" ;;
          linux-*) target_slot="linux" ;;
          windows-*) target_slot="windows" ;;
          *) target_slot="__unknown__" ;;
        esac
        if [[ "$target_slot" == "__unknown__" ]] || [[ -n "$(read_active_version "$target_slot")" ]]; then
          echo "  deleting legacy file: ${R2_PREFIX}/bases/${bf}"
          r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/bases/${bf}"
        fi
      done < <(r2_rclone lsf --files-only "r2:${R2_BUCKET}/${R2_PREFIX}/bases" 2>/dev/null || true)
    elif [[ "$entry" == */ ]]; then
      echo "  purging stale prefix under ${R2_PREFIX}/: ${clean}/"
      r2_rclone purge "r2:${R2_BUCKET}/${R2_PREFIX}/${clean}"
    else
      local target_slot=""
      case "$clean" in
        repack-kit-common.tar.zst|web-tools.tar.zst) target_slot="common" ;;
        macos-cache-ios.*) target_slot="macos-cache-ios" ;;
        macos-cache-macos.*) target_slot="macos-cache-macos" ;;
        *) target_slot="__unknown__" ;;
      esac
      if [[ "$target_slot" == "__unknown__" ]] || [[ -n "$(read_active_version "$target_slot")" ]]; then
        echo "  deleting legacy file: ${R2_PREFIX}/${clean}"
        r2_rclone deletefile "r2:${R2_BUCKET}/${R2_PREFIX}/${clean}"
      fi
    fi
  done < <(r2_rclone lsf "r2:${R2_BUCKET}/${R2_PREFIX}" 2>/dev/null || true)
}

case "$CMD" in
  slot)
    SLOT=${1:?Expected slot name}
    KEEP=${2:-2}
    prune_slot "$SLOT" "$KEEP" ;;
  all)
    MIGRATE=0
    KEEP=2
    while (( $# )); do
      case "$1" in
        --migrate) MIGRATE=1; shift ;;
        *) KEEP=$1; shift ;;
      esac
    done
    echo "=== R2 bucket size BEFORE prune ==="
    r2_rclone size "r2:${R2_BUCKET}" || true
    if (( MIGRATE )); then
      for s in "${KNOWN_SLOTS[@]}"; do
        migrate_legacy_slot "$s"
      done
    fi
    for s in "${KNOWN_SLOTS[@]}"; do
      prune_slot "$s" "$KEEP"
    done
    cleanup_legacy_and_orphans
    echo "=== R2 bucket size AFTER prune ==="
    r2_rclone size "r2:${R2_BUCKET}" || true
    echo "=== Remaining R2 objects ==="
    r2_rclone lsf -R --files-only "r2:${R2_BUCKET}" | sort || true ;;
  *)
    echo "Usage: r2-prune.sh <slot <slot> [keep]|all [--migrate] [keep]>" >&2; exit 2 ;;
esac
