import { httpActionGeneric } from "convex/server";

export type CliInstallConfig = {
  name: string;
  packageName: string;
  bin: string;
  private: boolean;
};

const PACKAGE_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const BIN_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;

function shQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function envPrefix(bin: string) {
  return bin
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

export function renderInstallScript(config: CliInstallConfig): string {
  if (!PACKAGE_NAME_RE.test(config.packageName)) {
    throw new Error(`Invalid CLI package name: ${config.packageName}`);
  }
  if (!BIN_NAME_RE.test(config.bin)) {
    throw new Error(`Invalid CLI bin name: ${config.bin}`);
  }

  const prefix = envPrefix(config.bin);
  const privateNote = config.private
    ? "# Note: packages/cli is currently marked private. Publish it to npm to install publicly.\n"
    : "";

  return `#!/bin/sh
# Install the ${config.name} CLI (${config.packageName}).
# Usage: curl -fsSL <origin>/install.sh | sh
${privateNote}set -eu

APP_NAME=${shQuote(config.name)}
PACKAGE=${shQuote(config.packageName)}
BIN=${shQuote(config.bin)}
VERSION="\${${prefix}_VERSION:-\${VERSION:-latest}}"
NO_MODIFY_PATH="\${${prefix}_NO_MODIFY_PATH:-\${NO_MODIFY_PATH:-}}"

case "$VERSION" in
  ""|*[!A-Za-z0-9._+-]*)
    echo "Invalid version: $VERSION" >&2
    exit 1
    ;;
esac

SPEC="\${PACKAGE}@\${VERSION}"
BIN_DIR=""

install_with_bun() {
  bun_bin="$1"
  echo "Installing $APP_NAME CLI ($SPEC) with Bun..."
  "$bun_bin" add -g "$SPEC"
  BIN_DIR="\${BUN_INSTALL:-$HOME/.bun}/bin"
}

if command -v bun >/dev/null 2>&1; then
  install_with_bun "$(command -v bun)"
elif command -v npm >/dev/null 2>&1; then
  echo "Installing $APP_NAME CLI ($SPEC) with npm..."
  npm install -g "$SPEC"
elif command -v pnpm >/dev/null 2>&1; then
  echo "Installing $APP_NAME CLI ($SPEC) with pnpm..."
  pnpm add -g "$SPEC"
else
  if ! command -v curl >/dev/null 2>&1; then
    echo "Error: Bun, npm, pnpm, or curl is required to install $APP_NAME CLI." >&2
    exit 1
  fi
  echo "No JavaScript package manager found. Installing Bun first..."
  if [ -n "$NO_MODIFY_PATH" ]; then
    curl -fsSL https://bun.com/install | BUN_NO_MODIFY_PATH=1 bash
  else
    curl -fsSL https://bun.com/install | bash
  fi
  BUN_BIN="\${BUN_INSTALL:-$HOME/.bun}/bin/bun"
  if [ ! -x "$BUN_BIN" ]; then
    echo "Error: Bun installation did not provide $BUN_BIN." >&2
    exit 1
  fi
  install_with_bun "$BUN_BIN"
fi

INSTALLED_BIN=""
if command -v "$BIN" >/dev/null 2>&1; then
  INSTALLED_BIN="$(command -v "$BIN")"
elif [ -n "$BIN_DIR" ] && [ -x "$BIN_DIR/$BIN" ]; then
  INSTALLED_BIN="$BIN_DIR/$BIN"
fi

if [ -n "$INSTALLED_BIN" ]; then
  INSTALLED_VERSION="$("$INSTALLED_BIN" --version 2>/dev/null || true)"
  if [ -n "$INSTALLED_VERSION" ]; then
    echo "Installed $APP_NAME CLI ($BIN $INSTALLED_VERSION)."
  else
    echo "Installed $APP_NAME CLI ($BIN)."
  fi
else
  echo "Installed $APP_NAME CLI ($SPEC)."
fi

if ! command -v "$BIN" >/dev/null 2>&1 && [ -n "$BIN_DIR" ]; then
  echo "Add $BIN_DIR to your PATH:"
  echo "  export PATH=\\"$BIN_DIR:\\$PATH\\""
fi

echo "Run '$BIN login' or '$BIN --help' to get started."
`;
}

export function installScriptResponse(config: CliInstallConfig): Response {
  return new Response(renderInstallScript(config), {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function createInstallHandler(config: CliInstallConfig) {
  return httpActionGeneric(async () => installScriptResponse(config));
}
