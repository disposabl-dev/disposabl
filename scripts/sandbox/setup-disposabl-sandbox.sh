#!/usr/bin/env bash
# Unified Disposabl sandbox setup script (Boat & Cubicle).
# Installs build + visual QA + Disposabl Canvas mobile simulator stack for Boat (/home/user) & Cubicle (/home/cubicle).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

if [ -n "${SANDBOX_USER:-}" ] && id "$SANDBOX_USER" >/dev/null 2>&1; then SB_USER="$SANDBOX_USER"
elif id user >/dev/null 2>&1; then SB_USER="user"
elif id cubicle >/dev/null 2>&1; then SB_USER="cubicle"
else echo "ERROR: could not detect sandbox user (set SANDBOX_USER)." >&2; exit 1; fi
SB_HOME="${SANDBOX_HOME:-$(getent passwd "$SB_USER" | cut -d: -f6)}"; [ -n "$SB_HOME" ] || SB_HOME="/home/$SB_USER"

PEACH_KEY="${PEACH_API_KEY:-}"; unset PEACH_API_KEY
cleanup() { unset PEACH_KEY; rm -f /var/lib/peachd/.init.key /run/disposabl-toolchain-sync.key /tmp/chrome.deb /tmp/peach-install.sh /tmp/peach-runtime.log /tmp/peach-native-host.log; }
trap cleanup EXIT

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DISPOSABL_CANVAS_SRC="${DISPOSABL_CANVAS_SRC:-$SCRIPT_DIR/../disposabl-canvas.ts}"
PEACH_BRIDGE_PORT="${PEACH_BRIDGE_PORT:-7668}"
DISPOSABL_CANVAS_PORT="${DISPOSABL_CANVAS_PORT:-7670}"
as_sb() { sudo -u "$SB_USER" -H env HOME="$SB_HOME" PATH="$SB_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$@"; }
echo "[disposabl-setup] user=$SB_USER home=$SB_HOME"

# 1. Core system packages (lean for Cubicle 40 GiB disk)
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  ca-certificates curl wget gnupg git jq unzip xz-utils tar ffmpeg librsvg2-bin python3 bsdutils procps socat sudo \
  libnss3 libgbm1 libvulkan1 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
  libxrandr2 libpango-1.0-0 libcairo2 libgtk-3-0 libnspr4 libdbus-1-3 fonts-liberation fonts-noto-color-emoji >/dev/null
apt-get install -y -qq --no-install-recommends libasound2t64 >/dev/null 2>&1 || apt-get install -y -qq --no-install-recommends libasound2 >/dev/null 2>&1 || true

# 2. GitHub CLI, Chrome (amd64), Bun, Node 22
if [ "${INSTALL_GH:-1}" = "1" ] && ! command -v gh >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -qq && apt-get install -y -qq --no-install-recommends gh >/dev/null
fi
if [ "${INSTALL_CHROME:-1}" = "1" ] && ! command -v google-chrome >/dev/null 2>&1; then
  if [ "$(dpkg --print-architecture)" = "amd64" ]; then
    curl -fsSL "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" -o /tmp/chrome.deb && apt-get install -y -qq /tmp/chrome.deb >/dev/null && rm -f /tmp/chrome.deb
  else echo "[disposabl-setup] non-amd64 arch ($(dpkg --print-architecture)); skipping google-chrome .deb"; fi
fi
command -v bun >/dev/null 2>&1 || curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash >/dev/null
mkdir -p "$SB_HOME/.bun/bin" "$SB_HOME/.local/bin" "$SB_HOME/workspace"
BUN_BIN="$(command -v bun)"; [ "$BUN_BIN" = "/usr/local/bin/bun" ] || ln -sfn "$BUN_BIN" /usr/local/bin/bun
ln -sfn /usr/local/bin/bun "$SB_HOME/.bun/bin/bun" && chown -R "$SB_USER:$SB_USER" "$SB_HOME/.bun" "$SB_HOME/.local" "$SB_HOME/workspace"
if ! command -v node >/dev/null 2>&1; then curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null && apt-get install -y -qq --no-install-recommends nodejs >/dev/null; fi

# 3. `one` CLI + `peachd` + Peach CLI/runtime (delegate to disposabl-toolchain-sync when present; fallback if standalone)
SYNC_BIN=""
if [ -x /usr/local/sbin/disposabl-toolchain-sync ]; then SYNC_BIN=/usr/local/sbin/disposabl-toolchain-sync
elif [ -x /tmp/disposabl-toolchain-sync ]; then install -m 0755 -o root -g root /tmp/disposabl-toolchain-sync /usr/local/sbin/disposabl-toolchain-sync; SYNC_BIN=/usr/local/sbin/disposabl-toolchain-sync; fi

if [ -n "$SYNC_BIN" ]; then
  [ -n "$PEACH_KEY" ] && (umask 077; printf '%s' "$PEACH_KEY" > /run/disposabl-toolchain-sync.key; chmod 0600 /run/disposabl-toolchain-sync.key)
  SANDBOX_USER="$SB_USER" SANDBOX_HOME="$SB_HOME" "$SYNC_BIN" --force --no-restart
else
  mkdir -p /opt/disposabl/bin && chown root:root /opt/disposabl /opt/disposabl/bin && chmod 0755 /opt/disposabl /opt/disposabl/bin
  origin="${ONE_CLI_ORIGIN:-https://r2.peachsim.com/one-cli}"; target="${ONE_VERSION:-latest}"
  [ "$target" = "latest" ] && target="$(curl -fsSL --max-time 15 "$origin/channels/latest" | tr -d '[:space:]')"
  case "$(uname -m)" in arm64|aarch64) arch="arm64" ;; x86_64|amd64) arch="x64" ;; *) echo "ERROR: unsupported arch $(uname -m)" >&2; exit 1 ;; esac
  tmp_dir="$(mktemp -d)"
  curl -fsSL --retry 2 --connect-timeout 15 "$origin/$target/one-linux-$arch" -o "$tmp_dir/one"
  curl -fsSL --retry 2 --connect-timeout 15 "$origin/$target/one-linux-$arch.sha256" -o "$tmp_dir/one.sha256"
  expected="$(tr -d '[:space:]' < "$tmp_dir/one.sha256")"; actual="$(sha256sum "$tmp_dir/one" | awk '{print $1}')"
  [ -n "$expected" ] && [ "$actual" = "$expected" ] || { rm -rf "$tmp_dir"; echo "ERROR: one v$target checksum mismatch" >&2; exit 1; }
  install -m 0755 -o root -g root "$tmp_dir/one" /opt/disposabl/bin/one && rm -rf "$tmp_dir"
  ln -sfn /opt/disposabl/bin/one /usr/local/bin/one && ln -sfn /opt/disposabl/bin/one "$SB_HOME/.local/bin/one" && chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/one"
  id peachd >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/peachd --shell /usr/sbin/nologin peachd
  usermod -aG "$SB_USER" peachd && mkdir -p /var/lib/peachd/.peach "$SB_HOME/.peach"
  for sub in runtimes compilers kotlin cache desktop host; do
    [ -L "$SB_HOME/.peach/$sub" ] && rm -f "$SB_HOME/.peach/$sub"
    mkdir -p "$SB_HOME/.peach/$sub"
  done
  chown -R peachd:peachd /var/lib/peachd && chmod 0700 /var/lib/peachd && chown -hR "$SB_USER:$SB_USER" "$SB_HOME/.peach"
  if [ ! -x "$SB_HOME/.local/bin/peach" ]; then
    curl -fsSL https://peachsim.com/install.sh -o /tmp/peach-install.sh && as_sb env PEACH_HOME="$SB_HOME/.peach" PEACH_NO_SETUP=1 PEACH_NO_MODIFY_PATH=1 sh /tmp/peach-install.sh >/dev/null && rm -f /tmp/peach-install.sh
  else
    plog="$(mktemp /tmp/peach-upgrade.XXXXXX)"
    if ! as_sb env CI=1 PEACH_HOME="$SB_HOME/.peach" timeout 180 "$SB_HOME/.local/bin/peach" upgrade >"$plog" 2>&1; then grep -Eq "Sign-in needed|needs a Peach sign-in" "$plog" 2>/dev/null || { tail -n 30 "$plog" >&2 || true; rm -f "$plog"; exit 1; }; fi
    rm -f "$plog"
  fi
  ln -sfn "$SB_HOME/.local/bin/peach" /usr/local/bin/peach
  for sub in runtimes compilers kotlin cache desktop host; do [ -d "$SB_HOME/.peach/$sub" ] && [ ! -L "$SB_HOME/.peach/$sub" ] && { [ -L "/var/lib/peachd/.peach/$sub" ] || { rm -rf "/var/lib/peachd/.peach/$sub" && ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub" && chown -h peachd:peachd "/var/lib/peachd/.peach/$sub"; }; }; done
  if [ -n "$PEACH_KEY" ]; then
    PEACH_SHARED_DIRS=()
    for d in "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" "$SB_HOME/.peach/desktop" "$SB_HOME/.peach/host"; do
      [ -d "$d" ] && [ ! -L "$d" ] && PEACH_SHARED_DIRS+=("$d")
    done
    [ "${#PEACH_SHARED_DIRS[@]}" -gt 0 ] && chown -hR "peachd:$SB_USER" "${PEACH_SHARED_DIRS[@]}" && chmod -R g+rX "${PEACH_SHARED_DIRS[@]}"
    timeout 240 sudo -u peachd -g "$SB_USER" -H env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/peach runtime install >/tmp/peach-runtime.log 2>&1 || { tail -n 30 /tmp/peach-runtime.log >&2 || true; exit 1; }
    rm -f /tmp/peach-runtime.log
    if [ "$(uname -m)" = "x86_64" ]; then
      PEACH_HOST_FOUND=""
      for d in "$SB_HOME/.peach/desktop" "$SB_HOME/.peach/host"; do
        [ -d "$d" ] && [ ! -L "$d" ] || continue
        PEACH_HOST_FOUND="$(find "$d" -maxdepth 5 -type f -path '*/bin/peach-host' -print -quit 2>/dev/null || true)"
        [ -n "$PEACH_HOST_FOUND" ] && break
      done
      if [ -z "$PEACH_HOST_FOUND" ]; then
        if timeout 180 sudo -u peachd -g "$SB_USER" -H env CI=1 HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/peach desktop install --native --yes >/tmp/peach-native-host.log 2>&1; then
          echo "[disposabl-setup] installed Peach Linux x64 native headless host"
        else
          echo "[disposabl-setup] WARNING: Peach Linux x64 native headless host install failed (continuing with Chromium fallback)" >&2
          tail -n 15 /tmp/peach-native-host.log >&2 || true
        fi
        rm -f /tmp/peach-native-host.log
      fi
      for sub in desktop host; do
        if [ -d "/var/lib/peachd/.peach/$sub" ] && [ ! -L "/var/lib/peachd/.peach/$sub" ] && [ ! -L "$SB_HOME/.peach/$sub" ]; then
          mkdir -p "$SB_HOME/.peach/$sub"
          if cp -a "/var/lib/peachd/.peach/$sub/." "$SB_HOME/.peach/$sub/" 2>/dev/null; then
            rm -rf "/var/lib/peachd/.peach/$sub" && ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub" && chown -h peachd:peachd "/var/lib/peachd/.peach/$sub"
          fi
        fi
      done
    fi
    PEACH_SHARED_DIRS=()
    for d in "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" "$SB_HOME/.peach/desktop" "$SB_HOME/.peach/host"; do
      [ -d "$d" ] && [ ! -L "$d" ] && PEACH_SHARED_DIRS+=("$d")
    done
    [ "${#PEACH_SHARED_DIRS[@]}" -gt 0 ] && chown -hR "peachd:$SB_USER" "${PEACH_SHARED_DIRS[@]}" && chmod -R ug+rwX,o+rX "${PEACH_SHARED_DIRS[@]}"
    [ "${#PEACH_SHARED_DIRS[@]}" -gt 0 ] && find "${PEACH_SHARED_DIRS[@]}" -type d -exec chmod g+s {} + 2>/dev/null || true
    [ -f "$SB_HOME/.peach/runtimes/active" ] && chmod 0664 "$SB_HOME/.peach/runtimes/active"
  fi
fi

# 4. `@disposabl/cli`, `visual-capture`, Playwright, and Disposabl Canvas
if [ "${INSTALL_DISPOSABL:-1}" = "1" ] && ! command -v disposabl >/dev/null 2>&1; then
  as_sb bun install -g @disposabl/cli >/dev/null 2>&1 || true
  [ -x "$SB_HOME/.bun/bin/disposabl" ] && ln -sfn "$SB_HOME/.bun/bin/disposabl" /usr/local/bin/disposabl
fi

cat > /usr/local/bin/visual-capture <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
LANDSCAPE=0; [ "${1:-}" = "--landscape" ] && { LANDSCAPE=1; shift; }
APP_DIR="${1:-.}"; shift || true; ROUTES=("$@"); [ ${#ROUTES[@]} -eq 0 ] && ROUTES=("/")
cd "$APP_DIR"; [ -d dist ] || one build >/dev/null 2>&1
OUT="$APP_DIR/.one/captures/visual"; mkdir -p "$OUT"; rm -f "$OUT"/*.png
PORT=$((4200 + RANDOM % 1000)); one serve --port "$PORT" >/tmp/visual-capture-serve.log 2>&1 &
SRV=$!; trap "kill $SRV 2>/dev/null || true" EXIT
for _ in $(seq 1 30); do curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && break; sleep 0.25; done
[ "$LANDSCAPE" = "1" ] && SPECS=("mobile-landscape:844,390" "desktop:1280,720") || SPECS=("mobile:390,844" "tablet:768,900" "desktop:1440,900")
FLAGS=(--headless=new --no-sandbox --disable-dev-shm-usage --hide-scrollbars --enable-unsafe-webgpu --enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader --enable-features=Vulkan --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader --disable-vulkan-surface --ignore-gpu-blocklist --virtual-time-budget=4500)
for route in "${ROUTES[@]}"; do
  slug=$(echo "$route" | sed "s#^/##; s#[^a-zA-Z0-9_-]#-#g"); [ -z "$slug" ] && slug="home"
  for spec in "${SPECS[@]}"; do file="$OUT/${slug}-${spec%%:*}.png"; google-chrome "${FLAGS[@]}" --window-size="${spec##*:}" --screenshot="$file" "http://127.0.0.1:$PORT$route" >/dev/null 2>&1 || true; [ -f "$file" ] && echo "$file"; done
done
EOF
chmod 0755 /usr/local/bin/visual-capture && ln -sfn /usr/local/bin/visual-capture "$SB_HOME/.local/bin/visual-capture" && chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/visual-capture"

if [ -f "$DISPOSABL_CANVAS_SRC" ]; then install -m 0644 "$DISPOSABL_CANVAS_SRC" /usr/local/lib/disposabl-canvas.ts
elif [ -n "${DISPOSABL_CANVAS_URL:-}" ]; then curl -fsSL "$DISPOSABL_CANVAS_URL" -o /usr/local/lib/disposabl-canvas.ts && chmod 0644 /usr/local/lib/disposabl-canvas.ts
else echo "[disposabl-setup] WARNING: disposabl-canvas.ts not found (set DISPOSABL_CANVAS_SRC or DISPOSABL_CANVAS_URL)" >&2; fi

cat > /usr/local/bin/disposabl-canvas <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
exec /usr/local/bin/bun /usr/local/lib/disposabl-canvas.ts "$@"
EOF
chmod 0755 /usr/local/bin/disposabl-canvas
systemctl disable --now peach-canvas.service >/dev/null 2>&1 || true
rm -f /etc/systemd/system/peach-canvas.service /usr/local/bin/peach-canvas /usr/local/lib/peach-canvas.ts

# 5. Isolated peach-bridge-run, peach-bridge-bootstrap, and systemd units
cat > /usr/local/sbin/peach-bridge-run <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
export HOME="/var/lib/peachd" PEACH_HOME="/var/lib/peachd/.peach" PATH="/usr/local/bin:/usr/bin:/bin"
PORT="${PEACH_BRIDGE_PORT:-7668}"; KEY=""
[ -r /var/lib/peachd/.init.key ] && { KEY="$(cat /var/lib/peachd/.init.key)"; rm -f /var/lib/peachd/.init.key; }
[ -z "$KEY" ] && [ -r /run/ascii-secrets/env.sh ] && KEY="$(bash -c 'source /run/ascii-secrets/env.sh >/dev/null 2>&1 || true; printf %s "${PEACH_API_KEY:-}"')"
[ -z "$KEY" ] && { echo "peach-bridge: awaiting bootstrap (no key provided); staying idle."; exit 0; }
export PEACH_API_KEY="$KEY"; unset KEY
mkdir -p /run/peachd && rm -f "$PEACH_HOME/daemon.json" /run/peachd/daemon.json "/run/peachd/fetch-transport-${PORT}.json"
(
  for _ in $(seq 1 60); do
    [ -r "$PEACH_HOME/daemon.json" ] && [ ! -r /run/peachd/daemon.json ] && { cp "$PEACH_HOME/daemon.json" /run/peachd/daemon.json 2>/dev/null && chmod 0644 /run/peachd/daemon.json || true; }
    [ -r "$PEACH_HOME/fetch-transport/${PORT}.json" ] && [ ! -r "/run/peachd/fetch-transport-${PORT}.json" ] && { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); json.dump({"port":d.get("port"),"spki":d.get("spki")}, open(sys.argv[2],"w"))' "$PEACH_HOME/fetch-transport/${PORT}.json" "/run/peachd/fetch-transport-${PORT}.json" 2>/dev/null && chmod 0644 "/run/peachd/fetch-transport-${PORT}.json" || true; }
    [ -r /run/peachd/daemon.json ] && [ -r "/run/peachd/fetch-transport-${PORT}.json" ] && break
    sleep 0.25
  done
) &
exec /usr/local/bin/peach serve --quiet --port "$PORT"
EOF

cat > /usr/local/sbin/peach-bridge-bootstrap <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
PORT="${PEACH_BRIDGE_PORT:-7668}"; KEY=""; [ ! -t 0 ] && KEY="$(cat)"
start_canvas() { systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true; systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true; }
restart_canvas() { systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true; systemctl restart --no-block disposabl-canvas.service >/dev/null 2>&1 || true; }
bridge_ready() { (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null && [ -r /run/peachd/daemon.json ]; }
runtime_matches() {
  [ -r /run/peachd/daemon.json ] || return 1
  local disk_rt="" live_rt=""
  for f in /var/lib/peachd/.peach/runtimes/active /home/*/.peach/runtimes/active; do
    [ -r "$f" ] && { disk_rt="$(tr -d '[:space:]' < "$f" 2>/dev/null || true)"; [ -n "$disk_rt" ] && break; }
  done
  [ -n "$disk_rt" ] || return 0
  live_rt="$(python3 -c 'import json,sys
try: print(str(json.load(open(sys.argv[1])).get("activeRuntime") or "").strip())
except Exception: pass' /run/peachd/daemon.json 2>/dev/null || true)"
  [ -z "$live_rt" ] || [ "$disk_rt" = "$live_rt" ]
}
if systemctl is-active --quiet peach-bridge.service && bridge_ready && runtime_matches; then start_canvas; exit 0; fi
if [ -n "$KEY" ]; then
  mkdir -p /var/lib/peachd && chown peachd:peachd /var/lib/peachd && chmod 0700 /var/lib/peachd
  (umask 077; printf "%s" "$KEY" > /var/lib/peachd/.init.key; chown peachd:peachd /var/lib/peachd/.init.key; chmod 0600 /var/lib/peachd/.init.key)
  unset KEY
fi
systemctl reset-failed peach-bridge.service >/dev/null 2>&1 || true; systemctl restart peach-bridge.service
for _ in $(seq 1 60); do bridge_ready && { rm -f /var/lib/disposabl/peach-reload.pending; restart_canvas; exit 0; }; sleep 0.25; done
echo "peach-bridge-bootstrap: bridge did not become ready on :$PORT" >&2; exit 1
EOF
chmod 0755 /usr/local/sbin/peach-bridge-run /usr/local/sbin/peach-bridge-bootstrap

cat > /etc/systemd/system/peach-bridge.service <<EOF
[Unit]
Description=Peach Simulator Bridge Daemon (isolated peachd user)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0
[Service]
Type=simple
User=peachd
Group=peachd
SupplementaryGroups=${SB_USER}
Environment=PEACH_BRIDGE_PORT=${PEACH_BRIDGE_PORT}
RuntimeDirectory=peachd
RuntimeDirectoryMode=0755
RuntimeDirectoryPreserve=yes
ExecStart=/usr/local/sbin/peach-bridge-run
Restart=on-failure
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/disposabl-canvas.service <<EOF
[Unit]
Description=Disposabl Mobile Simulator Service (iOS, Android & Foldable Duo)
After=peach-bridge.service network-online.target
Wants=peach-bridge.service
StartLimitIntervalSec=0
[Service]
Type=simple
User=${SB_USER}
Group=${SB_USER}
Environment=HOME=${SB_HOME}
Environment=PEACH_HOME=${SB_HOME}/.peach
Environment=PATH=${SB_HOME}/.bun/bin:${SB_HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStartPre=/bin/sh -c 'for i in \$(seq 1 40); do [ -r /run/peachd/daemon.json ] && exit 0; sleep 0.5; done; exit 1'
ExecStart=/usr/local/bin/bun /usr/local/lib/disposabl-canvas.ts serve --port ${DISPOSABL_CANVAS_PORT} --resolution low --no-open
Restart=on-failure
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload 2>/dev/null || true
systemctl enable peach-bridge.service disposabl-canvas.service 2>/dev/null || true
apt-get clean -qq || true
rm -rf /var/lib/apt/lists/* /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh
rm -f "$SB_HOME/.bash_history" /root/.bash_history

echo "[disposabl-setup] OK"
echo "  one=$(one version 2>/dev/null || echo missing) bun=$(bun --version 2>/dev/null || echo missing) node=$(node --version 2>/dev/null || echo missing)"
echo "  peach=$("$SB_HOME/.local/bin/peach" --version 2>/dev/null | tr '\n' ' ' || echo missing) chrome=$(command -v google-chrome || echo missing)"
df -h /
