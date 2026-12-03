import { bootstrapR2Kit, defaultR2BaseUrl } from "../../../boat/exact";
import type { SandboxRef } from "@boatdev/convex";
import type { ActionCtx } from "../../_generated/server";
import { BoatError, command, writeFile } from "./boat";
import { SKILLS_V5 } from "./skillsV5";
import { DEFAULT_SUBQ_BASE_URL, subqRunnerScript } from "./subq";

export { defaultR2BaseUrl };
export const skillsV5Dir = "$HOME/.local/share/disposabl-skills-v5";
const workspace = "/home/user/disposabl-workspaces";
const runtime = "/dev/shm/disposabl";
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
  },
) {
  if (!/^[a-zA-Z0-9]+$/.test(threadId)) throw new Error("Malformed conversation identifier.");
  if (repository && !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) throw new Error("Malformed GitHub repository.");
  const r2BaseUrl = credentials?.r2BaseUrl ?? defaultR2BaseUrl;
  if (!/^https:\/\/[a-zA-Z0-9._/-]+$/.test(r2BaseUrl)) throw new Error("Malformed R2 cache origin.");

  const writes = [
    writeFile(ctx, ref, "/tmp/disposabl-session.json", JSON.stringify(session)),
    writeFile(ctx, ref, "/tmp/disposabl-workspace.mjs", helper),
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
      if [ -d '${directory}/apps/apps' ] && [ -d "$HOME/work/_temp/exact-sdk" ]; then
        mkdir -p '${directory}/apps/apps/.exact'
        ln -sfn "$(readlink -f "$HOME/work/_temp/exact-sdk")" '${directory}/apps/apps/.exact/checkout'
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
