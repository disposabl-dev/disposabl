#!/usr/bin/env bash
# Unified Disposabl sandbox setup script (Boat & Cubicle).
# Installs the full Disposabl build + visual QA + 10-device Disposabl Canvas stack
# identically for both Boat (`/home/user`) and Cubicle (`/home/cubicle`).
#
# Usage:
#   # On Boat or Cubicle (as root or user with passwordless sudo):
#   sudo bash scripts/sandbox/setup-disposabl-sandbox.sh
#
# Optional environment variables:
#   SANDBOX_USER          Default: auto-detect `user` (Boat), else `cubicle` (Cubicle)
#   PEACH_API_KEY         If set, installs the shared simulator runtime & Playwright driver
#                         as isolated user `peachd` (never written to $SANDBOX_HOME) and
#                         removes the ephemeral key before exiting.
#   DISPOSABL_CANVAS_SRC  Path to `scripts/disposabl-canvas.ts` (default: repo-relative path,
#                         or downloaded from DISPOSABL_CANVAS_URL if provided).
#   ONE_VERSION         Default: `latest`
#   INSTALL_GH          Default: `1`
#   INSTALL_CHROME      Default: `1`
#   INSTALL_DISPOSABL   Default: `1`

set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# Auto-detect sandbox user: Boat uses `user`, Cubicle uses `cubicle`.
if [ -n "${SANDBOX_USER:-}" ] && id "$SANDBOX_USER" >/dev/null 2>&1; then
  SB_USER="$SANDBOX_USER"
elif id user >/dev/null 2>&1; then
  SB_USER="user"
elif id cubicle >/dev/null 2>&1; then
  SB_USER="cubicle"
else
  echo "ERROR: could not detect sandbox user (set SANDBOX_USER)." >&2
  exit 1
fi
SB_HOME="${SANDBOX_HOME:-$(getent passwd "$SB_USER" | cut -d: -f6)}"
[ -n "$SB_HOME" ] || SB_HOME="/home/$SB_USER"

PEACH_KEY="${PEACH_API_KEY:-}"
unset PEACH_API_KEY
cleanup() {
  unset PEACH_KEY
  rm -f /var/lib/peachd/.init.key /tmp/chrome.deb /tmp/peach-install.sh /tmp/peach-runtime.log
}
trap cleanup EXIT

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DISPOSABL_CANVAS_SRC="${DISPOSABL_CANVAS_SRC:-$SCRIPT_DIR/../disposabl-canvas.ts}"
PEACH_BRIDGE_PORT="${PEACH_BRIDGE_PORT:-7668}"
DISPOSABL_CANVAS_PORT="${DISPOSABL_CANVAS_PORT:-7670}"

echo "[disposabl-setup] user=$SB_USER home=$SB_HOME"

# 1. Core system packages (lean to fit comfortably inside Cubicle 40 GiB default disk)
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  ca-certificates curl wget gnupg git jq unzip xz-utils tar \
  ffmpeg librsvg2-bin python3 bsdutils procps socat sudo \
  libnss3 libgbm1 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
  libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
  libpango-1.0-0 libcairo2 libgtk-3-0 libnspr4 libdbus-1-3 \
  fonts-liberation fonts-noto-color-emoji >/dev/null
apt-get install -y -qq --no-install-recommends libasound2t64 >/dev/null 2>&1 || \
  apt-get install -y -qq --no-install-recommends libasound2 >/dev/null 2>&1 || true

# 2. GitHub CLI (`gh`)
if [ "${INSTALL_GH:-1}" = "1" ] && ! command -v gh >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends gh >/dev/null
fi

# 3. Google Chrome (amd64) for SwiftShader WebGPU `visual-capture` & headless Disposabl Canvas
if [ "${INSTALL_CHROME:-1}" = "1" ] && ! command -v google-chrome >/dev/null 2>&1; then
  if [ "$(dpkg --print-architecture)" = "amd64" ]; then
    curl -fsSL "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" -o /tmp/chrome.deb
    apt-get install -y -qq /tmp/chrome.deb >/dev/null
    rm -f /tmp/chrome.deb
  else
    echo "[disposabl-setup] non-amd64 arch ($(dpkg --print-architecture)); skipping google-chrome .deb"
  fi
fi

# 4. Bun (1.5+ / latest) installed globally + symlinked to $SB_HOME/.bun/bin/bun
if ! command -v bun >/dev/null 2>&1; then
  curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash >/dev/null
fi
mkdir -p "$SB_HOME/.bun/bin" "$SB_HOME/.local/bin" "$SB_HOME/workspace"
BUN_BIN="$(command -v bun)"
if [ "$BUN_BIN" != "/usr/local/bin/bun" ]; then
  ln -sfn "$BUN_BIN" /usr/local/bin/bun
fi
ln -sfn /usr/local/bin/bun "$SB_HOME/.bun/bin/bun"
chown -R "$SB_USER:$SB_USER" "$SB_HOME/.bun" "$SB_HOME/.local" "$SB_HOME/workspace"

# 5. Node.js 22+ (if missing)
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq --no-install-recommends nodejs >/dev/null
fi

# 6. `one` CLI in root-owned /opt/disposabl/bin/one (immune to repo bun install downgrades)
mkdir -p /opt/disposabl/bin
chown root:root /opt/disposabl /opt/disposabl/bin
chmod 0755 /opt/disposabl /opt/disposabl/bin
install_one() {
  local origin="${ONE_CLI_ORIGIN:-https://r2.rnxsim.com/one-cli}"
  local target="${ONE_VERSION:-latest}"
  if [ "$target" = "latest" ]; then
    target="$(curl -fsSL --max-time 15 "$origin/channels/latest" | tr -d '[:space:]')"
  fi
  local arch
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="x64" ;;
    *) echo "ERROR: unsupported arch $(uname -m)" >&2; exit 1 ;;
  esac
  local tmp_dir; tmp_dir="$(mktemp -d)"
  curl -fsSL --retry 2 --connect-timeout 15 "$origin/$target/one-linux-$arch" -o "$tmp_dir/one"
  curl -fsSL --retry 2 --connect-timeout 15 "$origin/$target/one-linux-$arch.sha256" -o "$tmp_dir/one.sha256"
  local expected actual
  expected="$(tr -d '[:space:]' < "$tmp_dir/one.sha256")"
  actual="$(sha256sum "$tmp_dir/one" | awk '{print $1}')"
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    rm -rf "$tmp_dir"
    echo "ERROR: one v$target checksum mismatch" >&2
    exit 1
  fi
  chmod 0755 "$tmp_dir/one"
  chown root:root "$tmp_dir/one"
  mv -f "$tmp_dir/one" /opt/disposabl/bin/one
  rm -rf "$tmp_dir"
  ln -sfn /opt/disposabl/bin/one /usr/local/bin/one
  ln -sfn /opt/disposabl/bin/one "$SB_HOME/.local/bin/one"
  chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/one"
}
install_one

# 7. `@disposabl/cli` (`disposabl`)
if [ "${INSTALL_DISPOSABL:-1}" = "1" ] && ! command -v disposabl >/dev/null 2>&1; then
  sudo -u "$SB_USER" -H env HOME="$SB_HOME" PATH="/usr/local/bin:/usr/bin:/bin" \
    bun install -g @disposabl/cli >/dev/null 2>&1 || true
  if [ -x "$SB_HOME/.bun/bin/disposabl" ]; then
    ln -sfn "$SB_HOME/.bun/bin/disposabl" /usr/local/bin/disposabl
  fi
fi

# 8. `visual-capture` (SwiftShader WebGPU multi-viewport screenshot helper)
cat > /usr/local/bin/visual-capture <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
LANDSCAPE=0
if [ "${1:-}" = "--landscape" ]; then
  LANDSCAPE=1
  shift
fi
APP_DIR="${1:-.}"
shift || true
ROUTES=("$@")
if [ ${#ROUTES[@]} -eq 0 ]; then ROUTES=("/"); fi
cd "$APP_DIR"
if [ ! -d dist ]; then one build >/dev/null 2>&1; fi
OUT="$APP_DIR/.one/captures/visual"
mkdir -p "$OUT"
rm -f "$OUT"/*.png
PORT=$((4200 + RANDOM % 1000))
one serve --port "$PORT" >/tmp/visual-capture-serve.log 2>&1 &
SRV=$!
trap "kill $SRV 2>/dev/null || true" EXIT
for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1; then break; fi
  sleep 0.25
done
if [ "$LANDSCAPE" = "1" ]; then
  SPECS=("mobile-landscape:844,390" "desktop:1280,720")
else
  SPECS=("mobile:390,844" "tablet:768,900" "desktop:1440,900")
fi
CHROME_FLAGS=(
  --headless=new --no-sandbox --disable-dev-shm-usage --hide-scrollbars
  --enable-unsafe-webgpu --enable-unsafe-swiftshader
  --use-gl=angle --use-angle=swiftshader --enable-features=Vulkan --use-vulkan=swiftshader
  --ignore-gpu-blocklist --virtual-time-budget=4500
)
for route in "${ROUTES[@]}"; do
  slug=$(echo "$route" | sed "s#^/##; s#[^a-zA-Z0-9_-]#-#g")
  [ -z "$slug" ] && slug="home"
  for spec in "${SPECS[@]}"; do
    name="${spec%%:*}"
    size="${spec##*:}"
    file="$OUT/${slug}-${name}.png"
    google-chrome "${CHROME_FLAGS[@]}" --window-size="$size" --screenshot="$file" "http://127.0.0.1:$PORT$route" >/dev/null 2>&1 || true
    [ -f "$file" ] && echo "$file"
  done
done
EOF
chmod 0755 /usr/local/bin/visual-capture
ln -sfn /usr/local/bin/visual-capture "$SB_HOME/.local/bin/visual-capture"
chown -h "$SB_USER:$SB_USER" "$SB_HOME/.local/bin/visual-capture"

# 9. Isolated `peachd` user + Peach CLI + shared runtimes/caches
if ! id peachd >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/peachd --shell /usr/sbin/nologin peachd
fi
usermod -aG "$SB_USER" peachd
mkdir -p /var/lib/peachd/.peach "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/compilers" "$SB_HOME/.peach/kotlin" "$SB_HOME/.peach/cache"
chown -R peachd:peachd /var/lib/peachd
chmod 0700 /var/lib/peachd
chown -R "$SB_USER:$SB_USER" "$SB_HOME/.peach"

# Install or upgrade Peach CLI anonymously as $SB_USER (never passes PEACH_API_KEY into $SB_HOME).
# Upgrading an existing CLI before `peach runtime install` prevents runtime/CLI pin mismatches.
if [ ! -x "$SB_HOME/.local/bin/peach" ]; then
  curl -fsSL https://peachsim.com/install.sh -o /tmp/peach-install.sh
  sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" PEACH_NO_SETUP=1 PEACH_NO_MODIFY_PATH=1 \
    sh /tmp/peach-install.sh >/dev/null
  rm -f /tmp/peach-install.sh
else
  PEACH_UPGRADE_LOG="$(mktemp /tmp/peach-upgrade.XXXXXX)"
  if ! timeout 180 sudo -u "$SB_USER" -H env HOME="$SB_HOME" PEACH_HOME="$SB_HOME/.peach" \
    PATH="$SB_HOME/.local/bin:/usr/local/bin:/usr/bin:/bin" \
    "$SB_HOME/.local/bin/peach" upgrade >"$PEACH_UPGRADE_LOG" 2>&1; then
    if ! grep -Fq "Sign-in needed" "$PEACH_UPGRADE_LOG" 2>/dev/null; then
      tail -n 30 "$PEACH_UPGRADE_LOG" >&2 || true
      rm -f "$PEACH_UPGRADE_LOG"
      exit 1
    fi
  fi
  rm -f "$PEACH_UPGRADE_LOG"
fi
ln -sfn "$SB_HOME/.local/bin/peach" /usr/local/bin/peach

# Share runtimes/compilers/kotlin/cache between peachd and $SB_USER (zero duplicate GBs).
for sub in runtimes compilers kotlin cache; do
  if [ ! -L "/var/lib/peachd/.peach/$sub" ]; then
    rm -rf "/var/lib/peachd/.peach/$sub"
    ln -sfn "$SB_HOME/.peach/$sub" "/var/lib/peachd/.peach/$sub"
    chown -h peachd:peachd "/var/lib/peachd/.peach/$sub"
  fi
done

# Optionally pre-install Peach runtime as isolated `peachd` (secret never touches $SB_HOME).
if [ -n "$PEACH_KEY" ]; then
  chown -R "peachd:$SB_USER" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
  chmod -R g+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
  timeout 240 sudo -u peachd -g "$SB_USER" -H env \
    HOME=/var/lib/peachd PEACH_HOME=/var/lib/peachd/.peach PEACH_API_KEY="$PEACH_KEY" \
    PATH=/usr/local/bin:/usr/bin:/bin \
    /usr/local/bin/peach runtime install >/tmp/peach-runtime.log 2>&1 || {
      tail -n 30 /tmp/peach-runtime.log >&2 || true
      exit 1
    }
  rm -f /tmp/peach-runtime.log
  chown -R "peachd:$SB_USER" "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
  chmod -R ug+rwX,o+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"
  find "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache" -type d -exec chmod g+s {} + 2>/dev/null || true
  [ -f "$SB_HOME/.peach/runtimes/active" ] && chmod 0664 "$SB_HOME/.peach/runtimes/active"
fi

# 10. Pre-install playwright-core + Chromium for disposabl-canvas.service
PW_BASE="$SB_HOME/.peach/playwright-core"
if ! find "$PW_BASE" -maxdepth 4 -path '*/node_modules/playwright-core/package.json' 2>/dev/null | grep -q .; then
  PW_VER="${PLAYWRIGHT_CORE_VERSION:-1.66.1}"
  PW_DIR="$PW_BASE/$PW_VER"
  mkdir -p "$PW_DIR"
  chown -R "$SB_USER:$SB_USER" "$PW_BASE"
  sudo -u "$SB_USER" -H env HOME="$SB_HOME" PATH="/usr/local/bin:/usr/bin:/bin" bash -lc "cd '$PW_DIR' && npm init -y >/dev/null 2>&1 && npm install --no-audit --no-fund playwright-core@$PW_VER >/dev/null && ./node_modules/.bin/playwright-core install chromium >/dev/null"
fi

# 11. Install Disposabl Canvas script + wrapper (and clean up legacy peach-canvas unit if present)
if [ -f "$DISPOSABL_CANVAS_SRC" ]; then
  install -m 0644 "$DISPOSABL_CANVAS_SRC" /usr/local/lib/disposabl-canvas.ts
elif [ -n "${DISPOSABL_CANVAS_URL:-}" ]; then
  curl -fsSL "$DISPOSABL_CANVAS_URL" -o /usr/local/lib/disposabl-canvas.ts
  chmod 0644 /usr/local/lib/disposabl-canvas.ts
else
  echo "[disposabl-setup] WARNING: disposabl-canvas.ts not found (set DISPOSABL_CANVAS_SRC or DISPOSABL_CANVAS_URL)" >&2
fi

cat > /usr/local/bin/disposabl-canvas <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
exec /usr/local/bin/bun /usr/local/lib/disposabl-canvas.ts "$@"
EOF
chmod 0755 /usr/local/bin/disposabl-canvas
systemctl disable --now peach-canvas.service >/dev/null 2>&1 || true
rm -f /etc/systemd/system/peach-canvas.service /usr/local/bin/peach-canvas /usr/local/lib/peach-canvas.ts

# 11. Install isolated peach-bridge-run & peach-bridge-bootstrap
cat > /usr/local/sbin/peach-bridge-run <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

export HOME="/var/lib/peachd"
export PEACH_HOME="/var/lib/peachd/.peach"
export PATH="/usr/local/bin:/usr/bin:/bin"
PORT="${PEACH_BRIDGE_PORT:-7668}"

KEY=""
if [ -r /var/lib/peachd/.init.key ]; then
  KEY="$(cat /var/lib/peachd/.init.key)"
  rm -f /var/lib/peachd/.init.key
fi

if [ -z "$KEY" ] && [ -r /run/ascii-secrets/env.sh ]; then
  KEY="$(bash -c 'source /run/ascii-secrets/env.sh >/dev/null 2>&1 || true; printf %s "${PEACH_API_KEY:-}"')"
fi

if [ -z "$KEY" ]; then
  echo "peach-bridge: awaiting bootstrap (no key provided); staying idle."
  exit 0
fi

export PEACH_API_KEY="$KEY"
unset KEY

mkdir -p /run/peachd
rm -f "$PEACH_HOME/daemon.json" /run/peachd/daemon.json /run/peachd/fetch-transport-"${PORT}".json

(
  for _ in $(seq 1 60); do
    if [ -r "$PEACH_HOME/daemon.json" ] && [ ! -r /run/peachd/daemon.json ]; then
      cp "$PEACH_HOME/daemon.json" /run/peachd/daemon.json 2>/dev/null && chmod 0644 /run/peachd/daemon.json || true
    fi
    if [ -r "$PEACH_HOME/fetch-transport/${PORT}.json" ] && [ ! -r "/run/peachd/fetch-transport-${PORT}.json" ]; then
      python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); json.dump({"port":d.get("port"),"spki":d.get("spki")}, open(sys.argv[2],"w"))' \
        "$PEACH_HOME/fetch-transport/${PORT}.json" "/run/peachd/fetch-transport-${PORT}.json" 2>/dev/null \
        && chmod 0644 "/run/peachd/fetch-transport-${PORT}.json" || true
    fi
    if [ -r /run/peachd/daemon.json ] && [ -r "/run/peachd/fetch-transport-${PORT}.json" ]; then
      break
    fi
    sleep 0.25
  done
) &

exec /usr/local/bin/peach serve --quiet --port "$PORT"
EOF
chmod 0755 /usr/local/sbin/peach-bridge-run

cat > /usr/local/sbin/peach-bridge-bootstrap <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

PORT="${PEACH_BRIDGE_PORT:-7668}"
KEY=""
if [ ! -t 0 ]; then
  KEY="$(cat)"
fi

if systemctl is-active --quiet peach-bridge.service && (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null && [ -r /run/peachd/daemon.json ]; then
  systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true
  systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true
  exit 0
fi

if [ -n "$KEY" ]; then
  mkdir -p /var/lib/peachd
  chown peachd:peachd /var/lib/peachd
  chmod 0700 /var/lib/peachd
  umask 077
  printf "%s" "$KEY" > /var/lib/peachd/.init.key
  chown peachd:peachd /var/lib/peachd/.init.key
  chmod 0600 /var/lib/peachd/.init.key
  unset KEY
fi

systemctl reset-failed peach-bridge.service >/dev/null 2>&1 || true
systemctl restart peach-bridge.service

READY=0
for _ in $(seq 1 60); do
  if (exec 3<>/dev/tcp/127.0.0.1/"$PORT") 2>/dev/null && [ -r /run/peachd/daemon.json ]; then
    READY=1
    break
  fi
  sleep 0.25
done

if [ "$READY" -ne 1 ]; then
  echo "peach-bridge-bootstrap: bridge did not become ready on :$PORT" >&2
  exit 1
fi

systemctl reset-failed disposabl-canvas.service >/dev/null 2>&1 || true
systemctl start --no-block disposabl-canvas.service >/dev/null 2>&1 || true
EOF
chmod 0755 /usr/local/sbin/peach-bridge-bootstrap

# 12. Install systemd units (provider-agnostic; no Boat-only ascii-agent dependency)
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
Description=Disposabl Canvas (4 iOS + 4 Android + 2 Foldable Duos)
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

# 13. Clean up caches & secrets before snapshotting
apt-get clean -qq || true
rm -rf /var/lib/apt/lists/* /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh
rm -f "$SB_HOME/.bash_history" /root/.bash_history

echo "[disposabl-setup] OK"
echo "  one=$(one version 2>/dev/null || echo missing)"
echo "  bun=$(bun --version 2>/dev/null || echo missing)"
echo "  node=$(node --version 2>/dev/null || echo missing)"
echo "  peach=$("$SB_HOME/.local/bin/peach" --version 2>/dev/null | tr '\n' ' ' || echo missing)"
echo "  chrome=$(command -v google-chrome || echo missing)"
df -h /
