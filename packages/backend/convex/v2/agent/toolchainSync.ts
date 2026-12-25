export const TOOLCHAIN_SYNC_VERSION = "v7";
export const TOOLCHAIN_SYNC_MARKER = `# disposabl-toolchain-sync ${TOOLCHAIN_SYNC_VERSION}`;
export const TOOLCHAIN_SYNC_PATH = "/usr/local/sbin/disposabl-toolchain-sync";
export const TOOLCHAIN_SYNC_KEY_FILE = "/run/disposabl-toolchain-sync.key";

function encodeUtf8Base64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Root-executed script installed at `/usr/local/sbin/disposabl-toolchain-sync` inside
 * Boat (`/home/user`) and Cubicle (`/home/cubicle`) sandboxes.
 *
 * Responsibilities:
 * 1. Keep `one` in root-owned `/opt/disposabl/bin/one` (symlinked from `/usr/local/bin/one` and
 *    `$SANDBOX_HOME/.local/bin/one`) so old app repos running `bun install` can never downgrade it.
 * 2. Atomically upgrade `one` (SHA-256 verified + `mv -f`) with zero interruption to running processes.
 * 3. Upgrade `peach` CLI + native host as `$SANDBOX_USER`, and (when an ephemeral 0600 root key file
 *    is supplied) upgrade the shared Peach runtime as the isolated `peachd` user (never exposing
 *    `PEACH_API_KEY` to `$SANDBOX_USER`).
 * 4. If `peach` upgraded and no active `disposabl canvas` tunnel is connected, gracefully reload
 *    `peach-bridge.service` + `disposabl-canvas.service`. If an active tunnel is streaming, leave the
 *    running bridge untouched so nothing is interrupted.
 */
export const SANDBOX_TOOLCHAIN_SYNC_SCRIPT = `#!/usr/bin/env bash
${TOOLCHAIN_SYNC_MARKER}
set -euo pipefail

FORCE=0
NO_RESTART=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --no-restart) NO_RESTART=1 ;;
  esac
done

# Auto-detect sandbox user: Boat uses \`user\`, Cubicle uses \`cubicle\`.
if [ -n "\${SANDBOX_USER:-}" ] && id "$SANDBOX_USER" >/dev/null 2>&1; then
  SB_USER="$SANDBOX_USER"
elif id user >/dev/null 2>&1; then
  SB_USER="user"
elif id cubicle >/dev/null 2>&1; then
  SB_USER="cubicle"
else
  SB_USER="\${SUDO_USER:-root}"
fi
SB_HOME="\${SANDBOX_HOME:-$(getent passwd "$SB_USER" 2>/dev/null | cut -d: -f6 || echo "/home/$SB_USER")}"

KEY_FILE="${TOOLCHAIN_SYNC_KEY_FILE}"
PEACH_KEY=""
if [ -r "$KEY_FILE" ]; then
  PEACH_KEY="$(cat "$KEY_FILE" 2>/dev/null || true)"
  rm -f "$KEY_FILE"
fi
cleanup() {
  unset PEACH_KEY
  rm -f "$KEY_FILE"
}
trap cleanup EXIT

LOG_FILE="/tmp/disposabl-toolchain-sync.log"
if [ "$FORCE" -ne 1 ]; then
  mkdir -p /tmp
  # Keep log bounded and readable for debugging; never write secrets here.
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 262144 ]; then
    : > "$LOG_FILE"
  fi
  exec >>"$LOG_FILE" 2>&1
fi

log() {
  printf '[toolchain-sync %s] %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

mkdir -p /var/lib/disposabl /var/lock /opt/disposabl/bin
chown root:root /opt/disposabl /opt/disposabl/bin
chmod 0755 /opt/disposabl /opt/disposabl/bin

# Serialize concurrent sync triggers so background runs never collide.
exec 9>/var/lock/disposabl-toolchain-sync.lock
if ! flock -n 9; then
  exit 0
fi

# Always ensure /opt/disposabl/bin/one exists and symlinks are wired (fast, zero network).
if [ ! -x /opt/disposabl/bin/one ] && [ -x "$SB_HOME/.local/bin/one" ] && [ ! -L "$SB_HOME/.local/bin/one" ]; then
  cp -f "$SB_HOME/.local/bin/one" /opt/disposabl/bin/.one.mig
  chown root:root /opt/disposabl/bin/.one.mig
  chmod 0755 /opt/disposabl/bin/.one.mig
  mv -f /opt/disposabl/bin/.one.mig /opt/disposabl/bin/one
fi
if [ -x /opt/disposabl/bin/one ]; then
  ln -sfn /opt/disposabl/bin/one /usr/local/bin/one
  mkdir -p "$SB_HOME/.local/bin"
  ln -sfn /opt/disposabl/bin/one "$SB_HOME/.local/bin/one"
  chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/one" 2>/dev/null || true
fi

SYNC_INTERVAL="\${SYNC_INTERVAL_SECONDS:-21600}"
STAMP_FILE="/var/lib/disposabl/toolchain-sync.ts"
NOW="$(date +%s)"
if [ "$FORCE" -ne 1 ] && [ -r "$STAMP_FILE" ]; then
  LAST="$(cat "$STAMP_FILE" 2>/dev/null || echo 0)"
  if [[ "$LAST" =~ ^[0-9]+$ ]] && [ $((NOW - LAST)) -lt "$SYNC_INTERVAL" ]; then
    exit 0
  fi
fi

# Mark check started with a 10-minute retry backoff in case the network fails mid-sync.
RETRY_STAMP=$((NOW - SYNC_INTERVAL + 600))
printf '%s\\n' "$RETRY_STAMP" > "$STAMP_FILE"

ALL_OK=1

# 1. Atomic One CLI upgrade (never interrupts running processes).
sync_one() {
  local origin="\${ONE_CLI_ORIGIN:-https://r2.rnxsim.com/one-cli}"
  local channel="\${ONE_CHANNEL:-latest}"
  local target="\${ONE_VERSION:-}"
  if [ -z "$target" ] || [ "$target" = "latest" ]; then
    target="$(curl -fsSL --max-time 10 "$origin/channels/$channel" 2>/dev/null | tr -d '[:space:]' || true)"
  fi
  if ! printf '%s' "$target" | grep -Eq '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$'; then
    log "one: could not resolve latest version; keeping current"
    return 1
  fi

  local current=""
  if [ -x /opt/disposabl/bin/one ]; then
    current="$(/opt/disposabl/bin/one version 2>/dev/null | grep -Eo '[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?' | head -n 1 || true)"
  fi
  if [ "$current" = "$target" ]; then
    log "one: up-to-date (v$current)"
    return 0
  fi

  local arch
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *) log "one: unsupported arch $(uname -m)"; return 1 ;;
  esac

  local tmp_dir tmp_bin tmp_sha artifact url expected_sha actual_sha ver_out
  tmp_dir="$(mktemp -d /tmp/one-sync.XXXXXX)"
  tmp_bin="$tmp_dir/one"
  tmp_sha="$tmp_dir/one.sha256"
  artifact="one-linux-$arch"
  url="$origin/$target/$artifact"

  if ! curl -fsSL --retry 2 --connect-timeout 15 "$url" -o "$tmp_bin" || \
     ! curl -fsSL --retry 2 --connect-timeout 15 "$url.sha256" -o "$tmp_sha"; then
    rm -rf "$tmp_dir"
    log "one: download failed for v$target"
    return 1
  fi

  expected_sha="$(tr -d '[:space:]' < "$tmp_sha")"
  actual_sha="$(sha256sum "$tmp_bin" | awk '{print $1}')"
  if [ -z "$expected_sha" ] || [ "$actual_sha" != "$expected_sha" ]; then
    rm -rf "$tmp_dir"
    log "one: checksum mismatch for v$target"
    return 1
  fi

  chmod 0755 "$tmp_bin"
  chown root:root "$tmp_bin"
  ver_out="$("$tmp_bin" --version 2>/dev/null || true)"
  if [ "$ver_out" != "one v$target" ]; then
    rm -rf "$tmp_dir"
    log "one: verification failed (got '$ver_out')"
    return 1
  fi

  mv -f "$tmp_bin" /opt/disposabl/bin/one
  rm -rf "$tmp_dir"
  ln -sfn /opt/disposabl/bin/one /usr/local/bin/one
  mkdir -p "$SB_HOME/.local/bin"
  ln -sfn /opt/disposabl/bin/one "$SB_HOME/.local/bin/one"
  chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/one" 2>/dev/null || true
  log "one: upgraded \${current:-none} -> v$target"
  return 0
}

# 2. Peach CLI + runtime install/upgrade (CLI/host installed or upgraded anonymously as $SB_USER;
#    authenticated runtime installed/upgraded as isolated peachd user so PEACH_API_KEY never touches $SB_HOME).
sync_peach() {
  local peach_bin="$SB_HOME/.local/bin/peach"
  local before after peach_log rt_log ok=1

  # Ensure isolated peachd user & shared directories exist (supports both fresh and pre-provisioned boxes).
  if ! id peachd >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /var/lib/peachd --shell /usr/sbin/nologin peachd 2>/dev/null || true
  fi
  if id peachd >/dev/null 2>&1; then
    usermod -aG "$SB_USER" peachd 2>/dev/null || true
    mkdir -p /var/lib/peachd/.peach
    chown -R peachd:peachd /var/lib/peachd 2>/dev/null || true
    chmod 0700 /var/lib/peachd 2>/dev/null || true
  fi
  mkdir -p "$SB_HOME/.local/bin" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/compilers" "$SB_HOME/.peach/kotlin" "$SB_HOME/.peach/cache"
  chown "$SB_USER:$SB_USER" "$SB_HOME/.local" "$SB_HOME/.local/bin" "$SB_HOME/.peach" "$SB_HOME/.peach/compilers" "$SB_HOME/.peach/kotlin" 2>/dev/null || true

  if [ -x "$peach_bin" ]; then
    before="$(sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" "$peach_bin" --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || true)"
  else
    before="none"
  fi
  peach_log="$(mktemp /tmp/peach-upgrade.XXXXXX)"

  # Step 2a: Install Peach CLI if missing, otherwise upgrade CLI + native host anonymously (without PEACH_API_KEY).
  # Note: when no key is passed, peach upgrade exits non-zero at the final runtime step even after
  # successfully upgrading the CLI and native host, so we inspect the log instead of failing early.
  if [ ! -x "$peach_bin" ]; then
    local install_sh
    install_sh="$(mktemp /tmp/peach-install.XXXXXX)"
    if curl -fsSL --retry 2 --connect-timeout 15 https://peachsim.com/install.sh -o "$install_sh" && \
       chmod 0644 "$install_sh" && \
       timeout 180 sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" PEACH_NO_SETUP=1 PEACH_NO_MODIFY_PATH=1 PATH="$SB_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" sh "$install_sh" >"$peach_log" 2>&1; then
      log "peach: installed CLI into $peach_bin"
    else
      log "peach: CLI install failed"
      tail -n 15 "$peach_log" | while IFS= read -r line; do log "peach: $line"; done
      ok=0
    fi
    rm -f "$install_sh"
  elif ! timeout 180 sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" PATH="$SB_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$peach_bin" upgrade >"$peach_log" 2>&1; then
    if ! grep -Fq "Sign-in needed" "$peach_log" 2>/dev/null; then
      log "peach: CLI upgrade failed"
      tail -n 15 "$peach_log" | while IFS= read -r line; do log "peach: $line"; done
      ok=0
    fi
  fi
  rm -f "$peach_log"

  if [ ! -x "$peach_bin" ]; then
    return 1
  fi
  ln -sfn "$peach_bin" /usr/local/bin/peach

  # Ensure peachd shares $SB_USER's runtimes/compilers/kotlin/cache via symlinks and can write lazy packs.
  if [ -d /var/lib/peachd/.peach ]; then
    for sub in runtimes compilers kotlin cache; do
      if [ -d "$SB_HOME/.peach/$sub" ] && [ ! -L "/var/lib/peachd/.peach/$sub" ]; then
        rm -rf "/var/lib/peachd/.peach/$sub"
        ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub"
        chown -h peachd:peachd "/var/lib/peachd/.peach/$sub" 2>/dev/null || true
      fi
    done
  fi
  if id peachd >/dev/null 2>&1; then
    mkdir -p "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
    chown -R "peachd:$SB_USER" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    chmod -R ug+rwX,o+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    find "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" -type d -exec chmod g+s {} + 2>/dev/null || true
  fi

  # Step 2b: When PEACH_KEY is available, upgrade the shared Peach runtime as isolated user peachd.
  # Keep group=$SB_USER with g+rX during the install so user processes retain full read access with zero interruption.
  if [ -n "$PEACH_KEY" ] && id peachd >/dev/null 2>&1; then
    mkdir -p "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
    chown -R "peachd:$SB_USER" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    chmod -R g+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    rt_log="$(mktemp /tmp/peach-runtime.XXXXXX)"
    if ! timeout 180 sudo -u peachd -g "$SB_USER" -H env HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH="/usr/local/bin:/usr/bin:/bin" /usr/local/bin/peach runtime install >"$rt_log" 2>&1; then
      log "peach: runtime install failed"
      tail -n 15 "$rt_log" | while IFS= read -r line; do log "peach: $line"; done
      ok=0
    fi
    rm -f "$rt_log"
    chown -R "peachd:$SB_USER" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    chmod -R ug+rwX,o+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" 2>/dev/null || true
    find "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" -type d -exec chmod g+s {} + 2>/dev/null || true
    [ -f "$SB_HOME/.peach/runtimes/active" ] && chmod 0664 "$SB_HOME/.peach/runtimes/active" 2>/dev/null || true
  fi

  after="$(sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" "$peach_bin" --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || true)"
  if [ "$before" = "$after" ]; then
    log "peach: up-to-date ($after)"
    [ "$ok" -eq 1 ] && return 0 || return 1
  fi

  log "peach: upgraded ($before) -> ($after)"

  # Reload peach-bridge + disposabl-canvas ONLY if no active tunnel is streaming and we have the key.
  if [ "$NO_RESTART" -eq 1 ]; then
    [ "$ok" -eq 1 ] && return 0 || return 1
  fi
  if ! systemctl is-active --quiet peach-bridge.service 2>/dev/null; then
    [ "$ok" -eq 1 ] && return 0 || return 1
  fi

  local active_tunnels="0"
  if curl -sf --max-time 2 http://127.0.0.1:7670/health >/tmp/.peach-health.json 2>/dev/null; then
    active_tunnels="$(python3 -c 'import json; d=json.load(open("/tmp/.peach-health.json")); print(len(d.get("tunnels", [])))' 2>/dev/null || echo 1)"
    rm -f /tmp/.peach-health.json
  fi
  if [ "$active_tunnels" != "0" ]; then
    log "peach: active tunnels ($active_tunnels) present; deferring bridge reload to next restart"
    [ "$ok" -eq 1 ] && return 0 || return 1
  fi
  if [ -z "$PEACH_KEY" ]; then
    log "peach: upgraded on disk; no reload key supplied, next bootstrap will pick it up"
    [ "$ok" -eq 1 ] && return 0 || return 1
  fi

  mkdir -p /var/lib/peachd
  chown peachd:peachd /var/lib/peachd
  chmod 0700 /var/lib/peachd
  (
    umask 077
    printf '%s' "$PEACH_KEY" > /var/lib/peachd/.init.key
    chown peachd:peachd /var/lib/peachd/.init.key
    chmod 0600 /var/lib/peachd/.init.key
  )
  unset PEACH_KEY
  systemctl reset-failed peach-bridge.service >/dev/null 2>&1 || true
  systemctl restart peach-bridge.service >/dev/null 2>&1 || true
  for _ in $(seq 1 60); do
    if (exec 3<>/dev/tcp/127.0.0.1/7668) 2>/dev/null && [ -r /run/peachd/daemon.json ]; then
      break
    fi
    sleep 0.25
  done
  systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true
  systemctl restart --no-block disposabl-canvas.service >/dev/null 2>&1 || true
  log "peach: reloaded idle peach-bridge and disposabl-canvas onto latest runtime"
  [ "$ok" -eq 1 ] && return 0 || return 1
}

sync_one || ALL_OK=0
sync_peach || ALL_OK=0

if [ "$ALL_OK" -eq 1 ]; then
  printf '%s\\n' "$(date +%s)" > "$STAMP_FILE"
elif [ "$FORCE" -eq 1 ]; then
  exit 1
fi
`;

const SCRIPT_B64 = encodeUtf8Base64(SANDBOX_TOOLCHAIN_SYNC_SCRIPT);

/**
 * Builds a fast (<50ms) non-blocking shell snippet that:
 * 1. Self-installs/updates `/usr/local/sbin/disposabl-toolchain-sync` on new or existing sandboxes.
 * 2. Transfers an optional ephemeral Peach key into root-only `/run/disposabl-toolchain-sync.key`
 *    (either from a tmpfs file written via Cubicle `/files` so the secret never enters command
 *    history, or from inline base64 on Boat).
 * 3. Launches the throttled (6h) background sync via `systemd-run --no-block` (with `setsid` fallback)
 *    so agent startup, shell commands, and `disposabl canvas` are never blocked or interrupted.
 */
export function buildBackgroundToolchainSyncCommand(
  peachKeyB64?: string,
  opts?: { keySourceFile?: string },
): string {
  const lines: string[] = [
    `if ! grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null; then`,
    `  printf '%s' '${SCRIPT_B64}' | base64 -d | sudo tee '${TOOLCHAIN_SYNC_PATH}.tmp' >/dev/null && sudo chmod 0755 '${TOOLCHAIN_SYNC_PATH}.tmp' && sudo chown root:root '${TOOLCHAIN_SYNC_PATH}.tmp' && sudo mv -f '${TOOLCHAIN_SYNC_PATH}.tmp' '${TOOLCHAIN_SYNC_PATH}';`,
    `fi`,
  ];
  if (opts?.keySourceFile) {
    const safeSrc = opts.keySourceFile.replace(/'/g, "'\\''");
    lines.push(
      `if [ -r '${safeSrc}' ]; then sudo sh -c 'umask 077 && cat "$1" > "$2" && chmod 0600 "$2" && rm -f "$1"' _ '${safeSrc}' '${TOOLCHAIN_SYNC_KEY_FILE}' 2>/dev/null || rm -f '${safeSrc}'; fi`,
    );
  } else if (peachKeyB64) {
    lines.push(
      `printf '%s' '${peachKeyB64}' | base64 -d | sudo sh -c 'umask 077 && cat > "${TOOLCHAIN_SYNC_KEY_FILE}" && chmod 0600 "${TOOLCHAIN_SYNC_KEY_FILE}"' 2>/dev/null || true`,
    );
  }
  lines.push(
    `(sudo systemd-run --quiet --no-block --collect '${TOOLCHAIN_SYNC_PATH}' >/dev/null 2>&1 || setsid sudo '${TOOLCHAIN_SYNC_PATH}' >/dev/null 2>&1 </dev/null &) || true`,
  );
  return lines.join("\n");
}
