import { encodeUtf8Base64 } from "../lib/core";

export const TOOLCHAIN_SYNC_VERSION = "v14";
export const TOOLCHAIN_SYNC_MARKER = `# disposabl-toolchain-sync ${TOOLCHAIN_SYNC_VERSION}`;
export const TOOLCHAIN_SYNC_PATH = "/usr/local/sbin/disposabl-toolchain-sync";
export const TOOLCHAIN_SYNC_KEY_FILE = "/run/disposabl-toolchain-sync.key";

export const SANDBOX_TOOLCHAIN_SYNC_SCRIPT = `#!/usr/bin/env bash
${TOOLCHAIN_SYNC_MARKER}
set -euo pipefail
FORCE=0; NO_RESTART=0; BYPASS_INTERVAL=0
for arg in "$@"; do case "$arg" in --force) FORCE=1 ;; --no-restart) NO_RESTART=1 ;; --bypass-interval) BYPASS_INTERVAL=1 ;; esac; done

if [ -n "\${SANDBOX_USER:-}" ] && id "$SANDBOX_USER" >/dev/null 2>&1; then SB_USER="$SANDBOX_USER"
elif id user >/dev/null 2>&1; then SB_USER="user"
elif id cubicle >/dev/null 2>&1; then SB_USER="cubicle"
else SB_USER="\${SUDO_USER:-root}"; fi
SB_HOME="\${SANDBOX_HOME:-$(getent passwd "$SB_USER" 2>/dev/null | cut -d: -f6 || echo "/home/$SB_USER")}"

KEY_FILE="${TOOLCHAIN_SYNC_KEY_FILE}"; PEACH_KEY=""
[ -r "$KEY_FILE" ] && { PEACH_KEY="$(cat "$KEY_FILE" 2>/dev/null || true)"; rm -f "$KEY_FILE"; }
cleanup() { unset PEACH_KEY; rm -f "$KEY_FILE"; }; trap cleanup EXIT

LOG_FILE="/tmp/disposabl-toolchain-sync.log"
if [ "$FORCE" -ne 1 ]; then
  mkdir -p /tmp; [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 262144 ] && : > "$LOG_FILE"
  exec >>"$LOG_FILE" 2>&1
fi
log() { printf '[toolchain-sync %s] %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
log_tail() { log "$1"; tail -n 15 "$2" | while IFS= read -r l; do log "peach: $l"; done; }
as_sb() { sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" PATH="$SB_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$@"; }
link_one() {
  ln -sfn /opt/disposabl/bin/one /usr/local/bin/one
  mkdir -p "$SB_HOME/.local/bin" && ln -sfn /opt/disposabl/bin/one "$SB_HOME/.local/bin/one"
  chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/one" 2>/dev/null || true
}
fix_peach_perms() {
  local d dirs=()
  for d in "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" "$SB_HOME/.peach/desktop" "$SB_HOME/.peach/host"; do
    [ -L "$d" ] && continue
    mkdir -p "$d"
    [ -d "$d" ] && [ ! -L "$d" ] && dirs+=("$d")
  done
  [ "\${#dirs[@]}" -eq 0 ] && return 0
  chown -hR "peachd:$SB_USER" "\${dirs[@]}" 2>/dev/null || true
  chmod -R ug+rwX,o+rX "\${dirs[@]}" 2>/dev/null || true
  find "\${dirs[@]}" -type d -exec chmod g+s {} + 2>/dev/null || true
}
has_peach_native_host() {
  local d
  for d in "$SB_HOME/.peach/desktop" "$SB_HOME/.peach/host"; do
    [ -d "$d" ] && [ ! -L "$d" ] || continue
    [ -n "$(find "$d" -maxdepth 5 -type f -path '*/bin/peach-host' -print -quit 2>/dev/null || true)" ] && return 0
  done
  return 1
}
CANVAS_PENDING_FILE="/var/lib/disposabl/canvas-reload.pending"
PEACH_PENDING_FILE="/var/lib/disposabl/peach-reload.pending"
peach_runtime_stale() {
  [ -r /run/peachd/daemon.json ] || return 1
  local disk_rt="" live_rt=""
  for f in /var/lib/peachd/.peach/runtimes/active "$SB_HOME/.peach/runtimes/active"; do
    [ -r "$f" ] && { disk_rt="$(tr -d '[:space:]' < "$f" 2>/dev/null || true)"; [ -n "$disk_rt" ] && break; }
  done
  [ -n "$disk_rt" ] || return 1
  live_rt="$(python3 -c 'import json,sys
try: print(str(json.load(open(sys.argv[1])).get("activeRuntime") or "").strip())
except Exception: pass' /run/peachd/daemon.json 2>/dev/null || true)"
  [ -n "$live_rt" ] && [ "$disk_rt" != "$live_rt" ]
}
peach_runtime_current() {
  [ -r /run/peachd/daemon.json ] || return 1
  local disk_rt="" live_rt=""
  for f in /var/lib/peachd/.peach/runtimes/active "$SB_HOME/.peach/runtimes/active"; do
    [ -r "$f" ] && { disk_rt="$(tr -d '[:space:]' < "$f" 2>/dev/null || true)"; [ -n "$disk_rt" ] && break; }
  done
  live_rt="$(python3 -c 'import json,sys
try: print(str(json.load(open(sys.argv[1])).get("activeRuntime") or "").strip())
except Exception: pass' /run/peachd/daemon.json 2>/dev/null || true)"
  [ -n "$live_rt" ] || return 1
  [ -z "$disk_rt" ] || [ "$disk_rt" = "$live_rt" ]
}
reload_pending_peach() {
  if ! systemctl is-active --quiet peach-bridge.service 2>/dev/null && ! canvas_service_running; then
    rm -f "$PEACH_PENDING_FILE"
    return 0
  fi
  if [ ! -f "$PEACH_PENDING_FILE" ] && ! peach_runtime_stale; then
    return 0
  fi
  [ "$NO_RESTART" -eq 1 ] && return 0
  if ! canvas_is_idle; then
    log "peach: active canvas session or unverified /health; keeping pending bridge reload"
    touch "$PEACH_PENDING_FILE" 2>/dev/null || true
    return 0
  fi
  if [ -z "$PEACH_KEY" ] && [ ! -r /run/ascii-secrets/env.sh ]; then
    log "peach: runtime reload pending; no reload key supplied, next bootstrap will pick it up"
    touch "$PEACH_PENDING_FILE" 2>/dev/null || true
    return 0
  fi
  if [ -n "$PEACH_KEY" ]; then
    mkdir -p /var/lib/peachd && chown peachd:peachd /var/lib/peachd && chmod 0700 /var/lib/peachd
    ( umask 077; printf '%s' "$PEACH_KEY" > /var/lib/peachd/.init.key; chown peachd:peachd /var/lib/peachd/.init.key; chmod 0600 /var/lib/peachd/.init.key )
    unset PEACH_KEY
  fi
  systemctl reset-failed peach-bridge.service >/dev/null 2>&1 || true
  systemctl restart peach-bridge.service >/dev/null 2>&1 || true
  local bridge_ok=0
  for _ in $(seq 1 60); do
    if (exec 3<>/dev/tcp/127.0.0.1/7668) 2>/dev/null && [ -r /run/peachd/daemon.json ]; then
      bridge_ok=1
      break
    fi
    sleep 0.25
  done
  if [ "$bridge_ok" -eq 1 ] && peach_runtime_current; then
    rm -f "$PEACH_PENDING_FILE"
  else
    touch "$PEACH_PENDING_FILE" 2>/dev/null || true
    log "peach: bridge did not confirm latest runtime after restart; keeping pending reload"
    return 1
  fi
  systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true
  if systemctl restart --no-block disposabl-canvas.service >/dev/null 2>&1; then rm -f "$CANVAS_PENDING_FILE"; fi
  log "peach: reloaded idle peach-bridge and disposabl-canvas onto latest runtime"
}
canvas_service_running() {
  case "$(systemctl is-active disposabl-canvas.service 2>/dev/null || true)" in
    active|activating|reloading) return 0 ;;
    *) return 1 ;;
  esac
}
canvas_is_idle() {
  canvas_service_running || return 0
  local health_json
  health_json="$(curl -sf --max-time 2 -H 'Connection: close' http://127.0.0.1:7670/health 2>/dev/null)" || return 1
  printf '%s' "$health_json" | python3 -c '
import json, os, sys
d = json.load(sys.stdin)
if not (isinstance(d, dict) and d.get("ok") is True and isinstance(d.get("tunnels"), list) and len(d["tunnels"]) == 0):
    sys.exit(1)
if d.get("busy") is True:
    sys.exit(1)
idle_s = d.get("idleSeconds")
if isinstance(idle_s, (int, float)) and idle_s < 30:
    sys.exit(1)
items = d.get("items")
if isinstance(items, list) and any(isinstance(i, dict) and i.get("status") == "booting" for i in items):
    sys.exit(1)
if "clients" in d:
    sys.exit(0 if type(d["clients"]) is int and d["clients"] == 0 else 1)
checked = False
for p in ("/proc/net/tcp", "/proc/net/tcp6"):
    if not os.path.exists(p):
        continue
    checked = True
    with open(p) as f:
        next(f, None)
        for line in f:
            cols = line.split()
            if len(cols) >= 4 and cols[1].upper().endswith(":1DF6") and cols[3] == "01":
                sys.exit(1)
sys.exit(0 if checked else 1)
' >/dev/null 2>&1
}
reload_pending_canvas() {
  [ -f "$CANVAS_PENDING_FILE" ] || return 0
  if ! canvas_service_running; then
    rm -f "$CANVAS_PENDING_FILE"
    return 0
  fi
  [ "$NO_RESTART" -eq 1 ] && return 0
  if ! canvas_is_idle; then
    log "canvas: active session or unverified /health; deferring reload"
    return 0
  fi
  systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true
  if systemctl restart --no-block disposabl-canvas.service >/dev/null 2>&1; then
    rm -f "$CANVAS_PENDING_FILE"
    log "canvas: reloaded idle disposabl-canvas onto latest script"
  else
    log "canvas: restart failed; keeping pending reload"
    return 1
  fi
}

mkdir -p /var/lib/disposabl /var/lock /opt/disposabl/bin
chown root:root /opt/disposabl /opt/disposabl/bin && chmod 0755 /opt/disposabl /opt/disposabl/bin
exec 9>/var/lock/disposabl-toolchain-sync.lock
flock -n 9 || exit 0

if [ ! -x /opt/disposabl/bin/one ] && [ -x "$SB_HOME/.local/bin/one" ] && [ ! -L "$SB_HOME/.local/bin/one" ]; then
  cp -f "$SB_HOME/.local/bin/one" /opt/disposabl/bin/.one.mig && chown root:root /opt/disposabl/bin/.one.mig && chmod 0755 /opt/disposabl/bin/.one.mig && mv -f /opt/disposabl/bin/.one.mig /opt/disposabl/bin/one
fi
[ -x /opt/disposabl/bin/one ] && link_one

SYNC_INTERVAL="\${SYNC_INTERVAL_SECONDS:-21600}"; STAMP_FILE="/var/lib/disposabl/toolchain-sync.ts"; NOW="$(date +%s)"
if [ "$FORCE" -ne 1 ] && [ "$BYPASS_INTERVAL" -ne 1 ] && [ -r "$STAMP_FILE" ]; then
  LAST="$(cat "$STAMP_FILE" 2>/dev/null || echo 0)"
  if [[ "$LAST" =~ ^[0-9]+$ ]] && [ $((NOW - LAST)) -lt "$SYNC_INTERVAL" ]; then
    reload_pending_peach || true
    reload_pending_canvas || true
    exit 0
  fi
fi
printf '%s\\n' $((NOW - SYNC_INTERVAL + 600)) > "$STAMP_FILE"
ALL_OK=1

sync_one() {
  local origin="\${ONE_CLI_ORIGIN:-https://r2.peachsim.com/one-cli}" channel="\${ONE_CHANNEL:-latest}" target="\${ONE_VERSION:-}" current="" arch tmp_dir url expected actual ver
  [ -z "$target" ] || [ "$target" = "latest" ] && target="$(curl -fsSL --max-time 10 "$origin/channels/$channel" 2>/dev/null | tr -d '[:space:]' || true)"
  printf '%s' "$target" | grep -Eq '^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$' || { log "one: could not resolve latest version; keeping current"; return 1; }
  [ -x /opt/disposabl/bin/one ] && current="$(/opt/disposabl/bin/one version 2>/dev/null | grep -Eo '[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?' | head -n 1 || true)"
  [ "$current" = "$target" ] && { log "one: up-to-date (v$current)"; return 0; }
  case "$(uname -m)" in arm64|aarch64) arch="arm64" ;; x86_64|amd64) arch="x64" ;; *) log "one: unsupported arch $(uname -m)"; return 1 ;; esac
  tmp_dir="$(mktemp -d /tmp/one-sync.XXXXXX)"; url="$origin/$target/one-linux-$arch"
  if ! curl -fsSL --retry 2 --connect-timeout 15 "$url" -o "$tmp_dir/one" || ! curl -fsSL --retry 2 --connect-timeout 15 "$url.sha256" -o "$tmp_dir/one.sha256"; then rm -rf "$tmp_dir"; log "one: download failed for v$target"; return 1; fi
  expected="$(tr -d '[:space:]' < "$tmp_dir/one.sha256")"; actual="$(sha256sum "$tmp_dir/one" | awk '{print $1}')"
  [ -n "$expected" ] && [ "$actual" = "$expected" ] || { rm -rf "$tmp_dir"; log "one: checksum mismatch for v$target"; return 1; }
  chmod 0755 "$tmp_dir/one" && chown root:root "$tmp_dir/one"
  ver="$("$tmp_dir/one" --version 2>/dev/null || true)"
  [ "$ver" = "one v$target" ] || { rm -rf "$tmp_dir"; log "one: verification failed (got '$ver')"; return 1; }
  mv -f "$tmp_dir/one" /opt/disposabl/bin/one && rm -rf "$tmp_dir" && link_one && log "one: upgraded \${current:-none} -> v$target"
}

sync_peach() {
  local peach_bin="$SB_HOME/.local/bin/peach" before="none" after rt_before="" rt_after="" peach_log rt_log host_log ok=1
  id peachd >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/peachd --shell /usr/sbin/nologin peachd 2>/dev/null || true
  id peachd >/dev/null 2>&1 && { usermod -aG "$SB_USER" peachd 2>/dev/null || true; mkdir -p /var/lib/peachd/.peach && chown -R peachd:peachd /var/lib/peachd 2>/dev/null || true && chmod 0700 /var/lib/peachd 2>/dev/null || true; }
  mkdir -p "$SB_HOME/.local/bin" "$SB_HOME/.peach"
  for sub in runtimes compilers kotlin cache desktop host; do
    [ -L "$SB_HOME/.peach/$sub" ] && rm -f "$SB_HOME/.peach/$sub"
    mkdir -p "$SB_HOME/.peach/$sub"
  done
  chown "$SB_USER:$SB_USER" "$SB_HOME/.local" "$SB_HOME/.local/bin" "$SB_HOME/.peach" "$SB_HOME/.peach"/{compilers,kotlin} 2>/dev/null || true
  [ -x "$peach_bin" ] && before="$(as_sb "$peach_bin" --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || true)"
  [ -r "$SB_HOME/.peach/runtimes/active" ] && rt_before="$(tr -d '[:space:]' < "$SB_HOME/.peach/runtimes/active" 2>/dev/null || true)"
  peach_log="$(mktemp /tmp/peach-upgrade.XXXXXX)"
  if [ ! -x "$peach_bin" ]; then
    local install_sh; install_sh="$(mktemp /tmp/peach-install.XXXXXX)"
    if curl -fsSL --retry 2 --connect-timeout 15 https://peachsim.com/install.sh -o "$install_sh" && chmod 0644 "$install_sh" && as_sb timeout 180 env PEACH_NO_SETUP=1 PEACH_NO_MODIFY_PATH=1 sh "$install_sh" >"$peach_log" 2>&1; then log "peach: installed CLI into $peach_bin"
    else log_tail "peach: CLI install failed" "$peach_log"; ok=0; fi
    rm -f "$install_sh"
  elif ! as_sb env CI=1 timeout 180 "$peach_bin" upgrade >"$peach_log" 2>&1; then
    grep -Eq "Sign-in needed|needs a Peach sign-in" "$peach_log" 2>/dev/null || { log_tail "peach: CLI upgrade failed" "$peach_log"; ok=0; }
  fi
  rm -f "$peach_log"; [ -x "$peach_bin" ] || return 1
  ln -sfn "$peach_bin" /usr/local/bin/peach
  if [ -d /var/lib/peachd/.peach ]; then
    for sub in runtimes compilers kotlin cache desktop host; do [ -d "$SB_HOME/.peach/$sub" ] && [ ! -L "$SB_HOME/.peach/$sub" ] && [ ! -L "/var/lib/peachd/.peach/$sub" ] && rm -rf "/var/lib/peachd/.peach/$sub" && ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub" && chown -h peachd:peachd "/var/lib/peachd/.peach/$sub" 2>/dev/null || true; done
  fi
  id peachd >/dev/null 2>&1 && fix_peach_perms
  if [ -n "$PEACH_KEY" ] && id peachd >/dev/null 2>&1; then
    rt_log="$(mktemp /tmp/peach-runtime.XXXXXX)"
    timeout 180 sudo -u peachd -g "$SB_USER" -H env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH="/usr/local/bin:/usr/bin:/bin" /usr/local/bin/peach runtime install >"$rt_log" 2>&1 || { log_tail "peach: runtime install failed" "$rt_log"; ok=0; }
    rm -f "$rt_log"; fix_peach_perms; [ -f "$SB_HOME/.peach/runtimes/active" ] && chmod 0664 "$SB_HOME/.peach/runtimes/active" 2>/dev/null || true
  fi
  [ -r "$SB_HOME/.peach/runtimes/active" ] && rt_after="$(tr -d '[:space:]' < "$SB_HOME/.peach/runtimes/active" 2>/dev/null || true)"
  after="$(as_sb "$peach_bin" --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || true)"
  if [ "$(uname -m)" = "x86_64" ] && [ -n "$PEACH_KEY" ] && id peachd >/dev/null 2>&1; then
    if [ "$FORCE" -eq 1 ] || [ "$before" != "$after" ] || [ "$rt_before" != "$rt_after" ] || ! has_peach_native_host; then
      host_log="$(mktemp /tmp/peach-native-host.XXXXXX)"
      if timeout 180 sudo -u peachd -g "$SB_USER" -H env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH="/usr/local/bin:/usr/bin:/bin" /usr/local/bin/peach desktop install --native --yes >"$host_log" 2>&1; then
        log "peach: installed Linux x64 native headless host"
      else
        log_tail "peach: warning: Linux x64 native headless host install failed (keeping Chromium fallback)" "$host_log"
      fi
      rm -f "$host_log"
      for sub in desktop host; do
        if [ -d "/var/lib/peachd/.peach/$sub" ] && [ ! -L "/var/lib/peachd/.peach/$sub" ] && [ ! -L "$SB_HOME/.peach/$sub" ]; then
          mkdir -p "$SB_HOME/.peach/$sub"
          if cp -a "/var/lib/peachd/.peach/$sub/." "$SB_HOME/.peach/$sub/" 2>/dev/null; then
            rm -rf "/var/lib/peachd/.peach/$sub" && ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub" && chown -h peachd:peachd "/var/lib/peachd/.peach/$sub" 2>/dev/null || true
          fi
        fi
      done
      fix_peach_perms
    fi
  fi
  if [ "$before" = "$after" ]; then
    if peach_runtime_stale || [ -f "$PEACH_PENDING_FILE" ]; then
      log "peach: on-disk runtime ($after) is newer than running daemon; reloading"
      touch "$PEACH_PENDING_FILE" 2>/dev/null || true
      reload_pending_peach || true
    else
      log "peach: up-to-date ($after)"
    fi
    [ "$ok" -eq 1 ]
    return
  fi
  log "peach: upgraded ($before) -> ($after)"
  touch "$PEACH_PENDING_FILE" 2>/dev/null || true
  reload_pending_peach || true
  [ "$ok" -eq 1 ]
}

sync_canvas() {
  local url="\${DISPOSABL_CANVAS_URL:-https://raw.githubusercontent.com/disposabl-dev/disposabl/main/scripts/disposabl-canvas.ts}" dest="/usr/local/lib/disposabl-canvas.ts" tmp cur="" next=""
  if ! mkdir -p /usr/local/lib || ! tmp="$(mktemp /usr/local/lib/.disposabl-canvas.ts.XXXXXX)"; then
    log "canvas: failed to create staging file"; return 1
  fi
  if ! curl -fsSL --retry 2 --connect-timeout 15 --max-time 30 "$url" -o "$tmp"; then rm -f "$tmp"; log "canvas: download failed"; return 1; fi
  if ! head -n 1 "$tmp" | grep -Fq '#!/usr/bin/env bun' || ! grep -Fq 'startCanvasServer' "$tmp"; then rm -f "$tmp"; log "canvas: unexpected payload"; return 1; fi
  next="$(sha256sum "$tmp" | awk '{print $1}')"
  [ -r "$dest" ] && cur="$(sha256sum "$dest" | awk '{print $1}')"
  if [ "$cur" = "$next" ]; then
    rm -f "$tmp"
    if [ -f "$CANVAS_PENDING_FILE" ]; then
      reload_pending_canvas
      return $?
    fi
    log "canvas: up-to-date (\${next:0:12})"
    return 0
  fi
  if ! (chmod 0644 "$tmp" && chown root:root "$tmp" && mv -f "$tmp" "$dest"); then
    rm -f "$tmp"; log "canvas: install failed"; return 1
  fi
  local cur_label="none"; [ -n "$cur" ] && cur_label="\${cur:0:12}"
  log "canvas: updated ($cur_label -> \${next:0:12})"
  if ! canvas_service_running; then
    rm -f "$CANVAS_PENDING_FILE"
    return 0
  fi
  printf '%s\\n' "$next" > "$CANVAS_PENDING_FILE"
  reload_pending_canvas
}

sync_one || ALL_OK=0
sync_peach || ALL_OK=0
sync_canvas || ALL_OK=0
if [ "$ALL_OK" -eq 1 ]; then printf '%s\\n' "$(date +%s)" > "$STAMP_FILE"; elif [ "$FORCE" -eq 1 ]; then exit 1; fi
`;

const SCRIPT_B64 = encodeUtf8Base64(SANDBOX_TOOLCHAIN_SYNC_SCRIPT);

export function buildBackgroundToolchainSyncCommand(
  peachKeyB64?: string,
  opts?: { keySourceFile?: string },
): string {
  const lines = [
    `_SYNC_ARGS=""`,
    `if ! grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null; then printf '%s' '${SCRIPT_B64}' | base64 -d | sudo tee '${TOOLCHAIN_SYNC_PATH}.tmp' >/dev/null && sudo chmod 0755 '${TOOLCHAIN_SYNC_PATH}.tmp' && sudo chown root:root '${TOOLCHAIN_SYNC_PATH}.tmp' && sudo mv -f '${TOOLCHAIN_SYNC_PATH}.tmp' '${TOOLCHAIN_SYNC_PATH}' && _SYNC_ARGS="--bypass-interval"; fi`,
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
    `(sudo systemd-run --quiet --no-block --collect '${TOOLCHAIN_SYNC_PATH}' $_SYNC_ARGS >/dev/null 2>&1 || setsid sudo '${TOOLCHAIN_SYNC_PATH}' $_SYNC_ARGS >/dev/null 2>&1 </dev/null &) || true`,
  );
  return lines.join("\n");
}
