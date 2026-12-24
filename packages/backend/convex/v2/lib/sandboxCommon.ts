"use node";

import { ConvexError } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, type ActionCtx } from "../../_generated/server";
import { resolveConvexToken } from "../../lib/convex";
import { resolveGithubToken } from "../../lib/github";

export type SandboxProvider = "boat" | "cubicle";
export type SandboxRef = { ownerId: string; key: string };

export type SandboxExecResult = {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
};

export type SandboxHostedPort = {
  url: string;
  browserUrl?: string;
  token?: string;
  authMode: "boat_cookie" | "cubicle_token";
  provider: SandboxProvider;
  reused: boolean;
};

export type EnsureSandboxResult = {
  ready: boolean;
  peachReady?: Promise<void>;
};

export const SANDBOX_SNAPSHOT = "disposabl-environment";
export const SANDBOX_TYPE = "default" as const;
export const WARM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

export const READY_SANDBOX_STATES = new Set(["ready", "idle", "running"]);
export const PAUSED_SANDBOX_STATES = new Set(["archived", "paused"]);
export const BROKEN_SANDBOX_STATES = new Set(["error", "cancelled", "deleted", "failed"]);

const GH_CRED_HELPER =
  '!f() { if [ "$1" = get ]; then printf "username=x-access-token\\npassword=%s\\n" "$GH_TOKEN"; fi; }; f';

export function resolveSandboxProvider(raw?: string | null): SandboxProvider {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized || normalized === "boat") return "boat";
  if (normalized === "cubicle") return "cubicle";
  throw new ConvexError(
    `Invalid DISPOSABL_SANDBOX_PROVIDER "${raw}". Expected "boat" or "cubicle".`,
  );
}

export function getSandboxProvider(): SandboxProvider {
  return resolveSandboxProvider(env.DISPOSABL_SANDBOX_PROVIDER);
}

export function sandboxRefFor(userId: string): SandboxRef {
  return { ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` };
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function clampTimeoutSeconds(timeoutSeconds?: number, fallback = 300): number {
  return Math.max(5, Math.min(600, Math.floor(timeoutSeconds ?? fallback)));
}

export function wrapShellCommand(
  command: string,
  opts: { cwd?: string; pty?: boolean; sourceEnvFile?: string },
): string {
  const cwdPrefix = opts.cwd?.trim() ? `cd -- ${shellSingleQuote(opts.cwd.trim())} || exit $?` : "";
  const prefix = [
    opts.sourceEnvFile ? `[ -r ${opts.sourceEnvFile} ] && . ${opts.sourceEnvFile}` : "",
    `[ -x /opt/disposabl/bin/one ] && export ONE_CLI_PREFIX=/opt/disposabl`,
    `export PATH="/opt/disposabl/bin:$HOME/.revyl/bin:$HOME/.bun/bin:$HOME/.local/bin:$PATH"`,
    cwdPrefix,
  ]
    .filter(Boolean)
    .join("\n");
  const full = `${prefix}\n${command}`;
  if (!opts.pty) return full;
  const b64 = Buffer.from(full, "utf8").toString("base64");
  return `T=$(mktemp /tmp/.dsp-pty.XXXXXX) && trap 'rm -f "$T"' EXIT && printf '%s' '${b64}' | base64 -d > "$T" && if command -v script >/dev/null 2>&1; then script -qefc "bash '$T'" /dev/null; else python3 -c 'import pty,sys; sys.exit(pty.spawn(["bash", sys.argv[1]]))' "$T"; fi`;
}

export function trimOutput(s: string): string {
  return s.length <= 12_000 ? s : `${s.slice(0, 8_000)}\n…[truncated]…\n${s.slice(-4_000)}`;
}

export function redactSecrets(output: string): string {
  let clean = output;
  for (const raw of [
    env.OPENROUTER_API_KEY,
    env.PEACH_API_KEY,
    env.BOAT_API_KEY,
    env.CUBICLE_API_KEY,
    env.CUBICLE_SSH_PRIVATE_KEY,
  ]) {
    const secret = raw?.trim();
    if (!secret) continue;
    if (clean.includes(secret)) clean = clean.split(secret).join("[REDACTED]");
    const b64 = Buffer.from(secret, "utf8").toString("base64");
    if (clean.includes(b64)) clean = clean.split(b64).join("[REDACTED]");
  }
  return clean;
}

export async function resolveSandboxEnv(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<Record<string, string>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const [gh, cx, key] = await Promise.all([
    saved?.github
      ? resolveGithubToken(userId, saved.github, (t) =>
          ctx
            .runMutation(internal.connections.internal.updateGithubTokens, {
              userId,
              installationId: saved.github!.installationId,
              ...t,
            })
            .then(() => {}),
        ).catch(() => null)
      : null,
    saved?.convex ? resolveConvexToken(userId, saved.convex).catch(() => null) : null,
    ctx.runAction(internal.platformKeys.issueSandboxApiKey, { userId }),
  ]);
  const revylKey = env.REVYL_API_KEY?.trim();
  return {
    DISPOSABL_API_KEY: key.apiKey,
    DISPOSABL_API_ORIGIN: key.origin,
    ...(revylKey ? { REVYL_API_KEY: revylKey } : {}),
    PEACH_AGENT: "1",
    ...(gh
      ? {
          GH_TOKEN: gh,
          GITHUB_TOKEN: gh,
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
          GIT_CONFIG_VALUE_0: "",
          GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
          GIT_CONFIG_VALUE_1: GH_CRED_HELPER,
        }
      : {}),
    ...(cx ? { CONVEX_OVERRIDE_ACCESS_TOKEN: cx, CONVEX_ACCESS_TOKEN: cx } : {}),
  };
}
