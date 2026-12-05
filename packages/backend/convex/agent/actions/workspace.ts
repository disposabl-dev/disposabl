import type { SandboxRef } from "@boatdev/convex";
import type { ActionCtx } from "../../_generated/server";
import { BoatError, boat, command, writeFile } from "./boat";
import { deviceLauncher } from "./devices";
import { pairedDeviceClient } from "./pairedDeviceClient";
import { SKILLS_V5 } from "./skillsV5";
import { DEFAULT_SUBQ_BASE_URL, subqRunnerScript } from "./subq";

export const defaultR2BaseUrl = "https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev/v2";
export const skillsV5Dir = "$HOME/.local/share/disposabl-skills-v5";
const workspace = "/home/user/disposabl-workspaces";
const runtime = "/dev/shm/disposabl";
const kitDir = "$HOME/.cache/exact-r2-kit";
const install = `set -eu
umask 077
install -d -m 700 ${runtime} ${runtime}/runs "$HOME/.local/lib/disposabl" "$HOME/.local/bin" "$HOME/.convex" "${workspace}"
export PATH="$HOME/.local/bin:$PATH"
case "$(bun --version 2>/dev/null || echo 0.0.0)" in
  0.*|1.[0-3].*) npm install --no-audit --no-fund --prefix "$HOME/.local/lib/disposabl" bun@1.4.5
                 ln -sf "$HOME/.local/lib/disposabl/node_modules/.bin/bun" "$HOME/.local/bin/bun";;
esac
rm -f ${runtime}/convex.json
install -m 600 /tmp/disposabl-session.json ${runtime}/session.json
rm -f /tmp/disposabl-session.json
if [ -f /tmp/disposabl-convex.json ]; then
  install -m 600 /tmp/disposabl-convex.json "$HOME/.convex/config.json"
  rm -f /tmp/disposabl-convex.json
fi
if [ -f /tmp/disposabl-github.json ]; then
  install -m 600 /tmp/disposabl-github.json ${runtime}/github.json
  rm -f /tmp/disposabl-github.json
fi
if [ -f /tmp/disposabl-subq.json ]; then
  install -m 600 /tmp/disposabl-subq.json ${runtime}/subq.json
  rm -f /tmp/disposabl-subq.json
fi
install -m 700 /tmp/disposabl-workspace.mjs "$HOME/.local/lib/disposabl/workspace.mjs"
rm -f /tmp/disposabl-workspace.mjs
if [ -f /tmp/disposabl-device ]; then
  install -m 755 /tmp/disposabl-device "$HOME/.local/bin/disposabl-device"
  rm -f /tmp/disposabl-device
fi
if [ -f /tmp/disposabl-subq-runner.mjs ]; then
  install -m 700 /tmp/disposabl-subq-runner.mjs "$HOME/.local/lib/disposabl/subq-runner.mjs"
  rm -f /tmp/disposabl-subq-runner.mjs
fi
if [ -f /tmp/disposabl-skills-v5.json ]; then
  bun -e '
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import { join } from "node:path";
    const home = process.env.HOME || "/home/user";
    const skills = JSON.parse(readFileSync("/tmp/disposabl-skills-v5.json", "utf8"));
    const roots = [
      join(home, ".local/share/disposabl-skills-v5"),
      join(home, ".codex/skills"),
      join(home, ".agents/skills"),
      join(home, ".claude/skills"),
      join(home, ".config/opencode/skills"),
    ];
    for (const root of roots) {
      for (const [name, content] of skills) {
        const dir = join(root, name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), content);
      }
    }
  '
  rm -f /tmp/disposabl-skills-v5.json
fi
git config --global user.name "Disposabl Agent"
git config --global user.email disposabl-agent@users.noreply.github.com
git config --global credential.https://github.com.useHttpPath true
git config --global --replace-all credential.https://github.com.helper '!bun "$HOME/.local/lib/disposabl/workspace.mjs" git'
printf '%s\\n' '#!/bin/sh' 'exec bun "$HOME/.local/lib/disposabl/workspace.mjs" gh "$@"' > "$HOME/.local/bin/gh"
printf '%s\\n' '#!/bin/sh' 'exec bun "$HOME/.local/lib/disposabl/workspace.mjs" preview "$@"' > "$HOME/.local/bin/disposabl-preview"
printf '%s\\n' '#!/bin/sh' 'exec bun x --bun --package @disposabl/cli@latest disposabl "$@"' > "$HOME/.local/bin/disposabl"
chmod 700 "$HOME/.local/bin/gh" "$HOME/.local/bin/disposabl-preview" "$HOME/.local/bin/disposabl"
`;

const bootstrapR2Kit = (r2BaseUrl: string) => `set -euo pipefail
KIT_DIR="${kitDir}"
R2_BASE='${r2BaseUrl}'
LEGACY_KIT="$HOME/.local/share/exact-r2-kit"
mkdir -p "$KIT_DIR" "$LEGACY_KIT" "$HOME/.cache/exact" "$HOME/.cargo" "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
touch "$HOME/.boatignore"
for pattern in \\
  '/disposabl-workspaces/**/node_modules/' \\
  '/disposabl-workspaces/**/.next/cache/' \\
  '/disposabl-workspaces/**/.gradle/' \\
  '/disposabl-workspaces/**/apps/apps/target/' \\
  '/disposabl-workspaces/**/apps/apps/dist/' \\
  '/.cargo/registry/' '/.cargo/git/' '/.gradle/caches/' '/.npm/_cacache/'; do
  grep -Fqx "$pattern" "$HOME/.boatignore" || printf '\\n%s\\n' "$pattern" >> "$HOME/.boatignore"
done
if [ ! -f "$KIT_DIR/.common-ready" ] || [ ! -f "$KIT_DIR/.web-tools-ready" ]; then
  if ! command -v zstd >/dev/null 2>&1; then
    sudo -n apt-get -qq update >/dev/null 2>&1 || true
    sudo -n DEBIAN_FRONTEND=noninteractive apt-get -qq install -y --no-install-recommends zstd >/dev/null 2>&1 || true
  fi
  pid_common=""
  pid_web=""
  COMMON_PTR="$(curl -fsSL --max-time 5 "$R2_BASE/current/common.json" 2>/dev/null || true)"
  COMMON_PREFIX="$(printf '%s' "$COMMON_PTR" | bun -e 'try { const p = JSON.parse(await Bun.stdin.text()).prefix; if (typeof p === "string") process.stdout.write(p.replace(/^\\/+|\\/+$/g, "")); } catch {}' 2>/dev/null || true)"
  COMMON_BASE="$R2_BASE"
  if [ -n "$COMMON_PREFIX" ]; then COMMON_BASE="$R2_BASE/$COMMON_PREFIX"; fi
  if [ ! -f "$KIT_DIR/.common-ready" ]; then
    (
      if curl -fsSL --retry 3 --connect-timeout 10 "$COMMON_BASE/repack-kit-common.tar.zst" | zstd -dc | tar -xf - -C "$KIT_DIR"; then
        touch "$KIT_DIR/.common-ready"
      fi
    ) &
    pid_common=$!
  fi
  if [ ! -f "$KIT_DIR/.web-tools-ready" ]; then
    (
      mkdir -p "$KIT_DIR/web-tools"
      if curl -fsSL --retry 2 --connect-timeout 8 "$COMMON_BASE/web-tools.tar.zst" 2>/dev/null | zstd -dc 2>/dev/null | tar -xf - -C "$KIT_DIR/web-tools" 2>/dev/null; then
        touch "$KIT_DIR/.web-tools-ready"
      fi
    ) &
    pid_web=$!
  fi
  [ -z "$pid_common" ] || wait "$pid_common" || true
  [ -z "$pid_web" ] || wait "$pid_web" || true
fi
[ -f "$KIT_DIR/.common-ready" ] || exit 0
# Move any legacy snapshot-persisted R2 kit out of ~/.local/share into excluded ~/.cache storage.
legacy_backup=""
for old in "$LEGACY_KIT"/{sdk,tools,hermes,apple,web-tools,target,EXACT_REF,.common-ready,.web-tools-ready,.game-web-ready,game-web-*}; do
  if [[ -e "$old" || -L "$old" ]]; then
    [ -n "$legacy_backup" ] || legacy_backup="$(mktemp -d "$HOME/.cache/exact-r2-legacy.XXXXXX")"
    mv -- "$old" "$legacy_backup/"
  fi
done
mkdir -p "$HOME/work/_temp"
ln -sfn "$KIT_DIR/sdk" "$HOME/work/_temp/exact-sdk"
if [ ! -d /home/user/.local/share/exact-boat/sdk/node_modules ]; then
  mkdir -p /home/user/.local/share/exact-boat 2>/dev/null || true
  ln -sfn "$KIT_DIR/sdk" /home/user/.local/share/exact-boat/sdk 2>/dev/null || true
fi
if [ -d "$KIT_DIR/hermes" ] && [ ! -d /home/user/.local/share/exact-boat/cargo/hermes-lean-sys ]; then
  mkdir -p /home/user/.local/share/exact-boat/cargo 2>/dev/null || true
  ln -sfn "$KIT_DIR/hermes" /home/user/.local/share/exact-boat/cargo/hermes-lean-sys 2>/dev/null || true
fi
if [ -d "$KIT_DIR/web-tools/tools" ]; then
  ln -sfn "$KIT_DIR/web-tools/tools" "$HOME/.cache/exact/tools"
elif [ -d "$KIT_DIR/web-tools/x86_64-unknown-linux-gnu" ]; then
  ln -sfn "$KIT_DIR/web-tools" "$HOME/.cache/exact/tools"
fi
if [ -d "$KIT_DIR/web-tools/binaryen" ]; then
  ln -sfn "$KIT_DIR/web-tools/binaryen" "$HOME/.cache/exact/binaryen"
fi
if [ -d "$KIT_DIR/hermes" ]; then
  ln -sfn "$KIT_DIR/hermes" "$HOME/.cargo/hermes-lean-sys"
fi
EXACT_REF="$(cat "$KIT_DIR/EXACT_REF" 2>/dev/null || true)"
if [ -n "$EXACT_REF" ] && [ -x "$KIT_DIR/tools/exact-bake" ] && [ -x "$KIT_DIR/tools/exact-js-bake" ]; then
  mkdir -p "$HOME/.cache/exact/ota-tools/$EXACT_REF"
  ln -sfn "$KIT_DIR/tools/exact-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-bake"
  ln -sfn "$KIT_DIR/tools/exact-js-bake" "$HOME/.cache/exact/ota-tools/$EXACT_REF/exact-js-bake"
fi
HERMES_BIN="$(find "$KIT_DIR/hermes" -type f -name hermesc -print -quit 2>/dev/null || true)"
HERMES_DIR=""
if [ -n "$HERMES_BIN" ]; then
  HERMES_DIR="$(dirname "$HERMES_BIN")"
  if [ "$(basename "$HERMES_DIR")" = "bin" ]; then HERMES_DIR="$(dirname "$HERMES_DIR")"; fi
fi
cat > "$KIT_DIR/env.sh" <<EOF
export EXACT="$KIT_DIR/sdk"
export EXACT_REF="$EXACT_REF"
export EXACT_R2_KIT="$KIT_DIR"
export EXACT_R2_BASE_URL="$R2_BASE"
export EXACT_BAKE_TOOL="$KIT_DIR/tools/exact-js-bake"
export EXACT_GRAPH_TOOL="$KIT_DIR/tools/exact-bake"
export EXACT_OTA_TOOLS_READY=1
export EXACT_REPACK_NO_RUST=1
unset EXACT_GAME_CACHE_READY
[ ! -x "$KIT_DIR/tools/exact-filesystem" ] || export EXACT_FS_TOOL="$KIT_DIR/tools/exact-filesystem"
export EXACT_APPLE_ROOT="$KIT_DIR/apple"
export CARGO_TARGET_DIR="$KIT_DIR/target"
export CARGO_BUILD_BUILD_DIR="$KIT_DIR/target"
[ -z "$HERMES_DIR" ] || export HERMES_LEAN_SYS_DIR="$HERMES_DIR"
export PATH="$KIT_DIR/apple/bin:$KIT_DIR/tools:\\$HOME/.cargo/bin:\\$HOME/.local/bin:\\$PATH"
EOF
cat > "$LEGACY_KIT/env.sh" <<'ENV'
[ ! -r "$HOME/.cache/exact-r2-kit/env.sh" ] || . "$HOME/.cache/exact-r2-kit/env.sh"
ENV
hook='[ ! -r "$HOME/.local/share/exact-r2-kit/env.sh" ] || . "$HOME/.local/share/exact-r2-kit/env.sh"'
for profile in "$HOME/.profile" "$HOME/.bashrc"; do
  touch "$profile"
  grep -Fqx "$hook" "$profile" || printf '\\n%s\\n' "$hook" >> "$profile"
done
cat > "$HOME/.local/bin/exact" <<'CLI'
#!/usr/bin/env bash
set -euo pipefail
[ ! -r "$HOME/.local/share/exact-r2-kit/env.sh" ] || . "$HOME/.local/share/exact-r2-kit/env.sh"
use_game_cache() {
  [[ \${EXACT_REF:-} =~ ^[a-f0-9]{40}$ ]] || return 1
  local cache="$EXACT_R2_KIT/game-web-$EXACT_REF"
  if [[ ! -d $cache ]]; then
    (
      flock -w 180 9 || exit 1
      [[ ! -d $cache ]] || exit 0
      pointer=$(curl -fsSL --max-time 8 "$EXACT_R2_BASE_URL/current/game-web.json") || exit 1
      prefix=$(printf '%s' "$pointer" | bun -e 'const p = await Bun.stdin.json(); if (p.ref !== process.env.EXACT_REF || !/^versions\\/game-web\\/[a-zA-Z0-9_-]+$/.test(p.prefix)) process.exit(1); console.log(p.prefix)') || exit 1
      stage=$(mktemp -d "$cache.XXXXXX") || exit 1
      trap 'rm -rf -- "$stage"' EXIT
      curl -fsSL --retry 2 --retry-max-time 240 --connect-timeout 10 --max-time 240 "$EXACT_R2_BASE_URL/$prefix/game-web.tar.zst" |
        zstd -dc | tar -xf - -C "$stage" || exit 1
      [[ -d $stage/.cargo && -d $stage/.cache/exact-native/cargo ]] || exit 1
      mv "$stage" "$cache"
    ) 9>"$cache.lock" || return 1
  fi
  export CARGO_HOME="$cache/.cargo" CARGO_TARGET_DIR="$cache/.cache/exact-native/cargo"
  export CARGO_BUILD_BUILD_DIR="$CARGO_TARGET_DIR" EXACT_GAME_CACHE_READY=1
  export PATH="$CARGO_HOME/bin:$PATH"
}
if [[ \${1:-} == --prefetch-game-cache ]]; then
  use_game_cache
  exit 0
fi
if [ -f exact.mjs ]; then
  case "\${1:-}" in
    dev|web|web-build|test|test-rust|prove|run|android|ios|mac|linux|windows)
      if [[ " $* " != *' --help '* && " $* " != *' -h '* ]] && bun -e '
        const manifest = await Bun.file("app.json").json().catch(() => null);
        if (manifest?.game) process.exit(0);
        if (!(await Bun.file("logic/src/lib.rs").exists())) process.exit(1);
        const { gameDefaults } = await import(process.env.EXACT + "/game/app/shells.mjs");
        process.exit(gameDefaults(process.cwd()) ? 0 : 1);
      ' 2>/dev/null; then
        use_game_cache || echo 'Exact game cache unavailable. Building with the installed toolchain.' >&2
      fi
      ;;
  esac
  exec bun exact.mjs "$@"
fi
exec bun "$EXACT/scripts/exact.mjs" "$@"
CLI
chmod 755 "$HOME/.local/bin/exact"
`;

const helper = `import { readFileSync, writeFileSync } from "node:fs";
const [tool, ...args] = process.argv.slice(2);
const session = JSON.parse(readFileSync("${runtime}/session.json", "utf8"));
async function access(provider, refresh = false) {
  const cache = "${runtime}/" + provider + ".json";
  if (!refresh) {
    try {
      const saved = JSON.parse(readFileSync(cache, "utf8"));
      if (Date.now() + 60_000 < saved.expiresAt) return saved;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const response = await fetch(session.origin + "/api/sandbox/" + provider, {
    method: "POST", headers: { Authorization: "Bearer " + session.token },
    redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("Workspace " + provider + " access failed (" + response.status + "). Run a new Disposabl turn.");
  const result = await response.json();
  writeFileSync(cache, JSON.stringify(result), { mode: 0o600 });
  return result;
}
try {
  if (tool === "git") {
    if (args[0] === "get") {
      const fields = Object.fromEntries(readFileSync(0, "utf8").trim().split("\\n").filter(Boolean).map(line => {
        const equals = line.indexOf("=");
        return [line.slice(0, equals), line.slice(equals + 1)];
      }));
      if (fields.protocol === "https" && fields.host === "github.com") {
        const { token } = await access("github");
        if (token) console.log("username=x-access-token\\npassword=" + token);
      }
    }
  } else if (tool === "gh") {
    const { token } = await access("github");
    const path = (process.env.PATH ?? "").split(":").filter(entry => entry !== process.env.HOME + "/.local/bin").join(":");
    const binary = Bun.which("gh", { PATH: path });
    if (!binary) throw new Error("GitHub CLI is unavailable.");
    const gh = Bun.spawn([binary, ...args], { stdin: "inherit", stdout: "inherit", stderr: "inherit",
      env: { ...process.env, GH_HOST: "github.com", GH_TOKEN: token } });
    process.exitCode = await gh.exited;
  } else if (tool === "preview") {
    let preview = await access("convex");
    if (args[0] === "prepare") {
      console.log("Convex preview access ready at " + preview.site);
      process.exit(0);
    }
    const build = Bun.spawn(["bun", "run", "generate:platforms"], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    const result = await build.exited;
    if (result) process.exit(result);
    const localKey = "disposabl_preview_" + crypto.randomUUID();
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 120, maxRequestBodySize: 4_000_000,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method !== "POST" || request.headers.get("Authorization") !== "Convex " + localKey || url.search)
          return new Response(null, { status: 403 });
        const body = await request.arrayBuffer();
        const send = () => fetch(session.origin + "/github/convex", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(120000), body,
          headers: {
            Authorization: "Bearer " + preview.session, "X-Disposabl-Operation": url.pathname,
            "X-Disposabl-Encoding": request.headers.get("Content-Encoding") ?? "",
          },
        });
        let response = await send();
        if (response.status === 401) {
          await response.body?.cancel();
          preview = await access("convex", true);
          response = await send();
        }
        const result = await response.text();
        return new Response(result || null, {
          status: response.status, headers: { "Content-Type": "application/json" },
        });
      },
    });
    try {
      const deploy = Bun.spawn(["bun", "run", "convex", "deploy", "--yes"], {
        stdin: "inherit", stdout: "inherit", stderr: "inherit",
        env: { ...process.env, CONVEX_DEPLOY_KEY: "", CONVEX_DEPLOYMENT: "",
          CONVEX_SELF_HOSTED_URL: server.url.origin, CONVEX_SELF_HOSTED_ADMIN_KEY: localKey },
      });
      process.exitCode = await deploy.exited;
      if (!process.exitCode) console.log("Convex preview deployed at " + preview.site);
    } finally {
      await server.stop();
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
`;

export async function installWorkspace(
  ctx: ActionCtx,
  ref: SandboxRef,
  session: { origin: string; token: string; expiresAt: number; turnId: string },
  threadId: string,
  appSlug?: string,
  repository?: string,
  credentials?: {
    convexToken?: string;
    github?: { owner: string; token: string; expiresAt: number };
    subq?: { apiKey: string; baseUrl?: string };
    installSkills?: boolean;
    r2BaseUrl?: string;
    pairedBoat?: boolean;
  },
) {
  if (!/^[a-zA-Z0-9]+$/.test(threadId)) throw new Error("Malformed conversation identifier.");
  if (repository && !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) throw new Error("Malformed GitHub repository.");
  const r2BaseUrl = credentials?.r2BaseUrl ?? defaultR2BaseUrl;
  if (!/^https:\/\/[a-zA-Z0-9._/-]+$/.test(r2BaseUrl)) throw new Error("Malformed R2 cache origin.");

  const writes = [
    writeFile(ctx, ref, "/tmp/disposabl-session.json", JSON.stringify(session)),
    writeFile(ctx, ref, "/tmp/disposabl-workspace.mjs", helper),
    writeFile(ctx, ref, "/tmp/disposabl-device", credentials?.pairedBoat ? pairedDeviceClient : deviceLauncher),
    writeFile(ctx, ref, "/tmp/disposabl-subq-runner.mjs", subqRunnerScript),
  ];
  if (credentials?.installSkills !== false) {
    writes.push(writeFile(ctx, ref, "/tmp/disposabl-skills-v5.json", JSON.stringify(SKILLS_V5)));
  }
  if (credentials?.convexToken) {
    writes.push(writeFile(ctx, ref, "/tmp/disposabl-convex.json", JSON.stringify({ accessToken: credentials.convexToken })));
  }
  if (credentials?.github) {
    writes.push(writeFile(ctx, ref, "/tmp/disposabl-github.json", JSON.stringify(credentials.github)));
  }
  if (credentials?.subq?.apiKey) {
    writes.push(writeFile(ctx, ref, "/tmp/disposabl-subq.json", JSON.stringify({
      apiKey: credentials.subq.apiKey,
      baseUrl: credentials.subq.baseUrl || DEFAULT_SUBQ_BASE_URL,
    })));
  }
  await Promise.all(writes);
  await command(ctx, ref, install, 60);
  // Start pre-installed Android Emulator and iPhone Duo in the background on every create and resume.
  if (!credentials?.pairedBoat) {
    await boat.spawn(ctx, { ...ref, command: '"$HOME/.local/bin/disposabl-device" start-bg' }).catch(() => {});
  }
  await command(ctx, ref, bootstrapR2Kit(r2BaseUrl), 180);
  try {
    await command(ctx, ref, `set -eu
      cd "$HOME"
      export PATH="$HOME/.local/bin:$PATH"
      unset DISPOSABL_API_ORIGIN DISPOSABL_API_KEY
      disposabl login status | bun -e 'if (!(await Bun.stdin.json()).currentUser?.id) process.exit(1)'`, 60);
  } catch {
    throw new BoatError("disposabl_session_unavailable");
  }
  if (appSlug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(appSlug)) throw new Error("Malformed app slug.");
  const parent = `${workspace}/${threadId}`;
  const directory = repository && appSlug ? `${parent}/${appSlug}` : parent;
  if (repository) {
    const origin = `https://github.com/${repository}.git`;
    await command(ctx, ref, `set -eu
      mkdir -p '${parent}'
      cd '${parent}'
      if [ ! -d '${directory}/.git' ] && [ ! -d '${directory}' ]; then
        GIT_TERMINAL_PROMPT=0 git clone '${origin}' '${directory}'
      fi
      if [ -d '${directory}/apps/apps' ] && [ -d "${kitDir}/sdk" ]; then
        mkdir -p '${directory}/apps/apps/.exact'
        ln -sfn "${kitDir}/sdk" '${directory}/apps/apps/.exact/checkout'
      fi`, 60);
  } else {
    await command(ctx, ref, `mkdir -p '${parent}'`);
  }
  return directory;
}

export function clearWorkspace(ctx: ActionCtx, ref: SandboxRef, turnId: string) {
  if (!/^[a-zA-Z0-9]+$/.test(turnId)) throw new Error("Malformed turn identifier.");
  return command(ctx, ref, `if grep -Fq '"turnId":"${turnId}"' ${runtime}/session.json 2>/dev/null; then
    rm -f ${runtime}/convex.json ${runtime}/subq.json
  fi
  if grep -Fq '"turnId":"${turnId}"' /tmp/disposabl-session.json 2>/dev/null; then
    rm -f /tmp/disposabl-session.json /tmp/disposabl-convex.json /tmp/disposabl-github.json /tmp/disposabl-subq.json
  fi`);
}
