"use node";

import { ConvexError } from "convex/values";
import { env } from "../../_generated/server";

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
export const BROKEN_SANDBOX_STATES = new Set(["error", "cancelled", "deleted", "failed"]);

export function resolveSandboxProvider(raw?: string | null): SandboxProvider {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (!normalized || normalized === "boat") return "boat";
  if (normalized === "cubicle") return "cubicle";
  throw new ConvexError(`Invalid DISPOSABL_SANDBOX_PROVIDER "${raw}". Expected "boat" or "cubicle".`);
}

export function getSandboxProvider(): SandboxProvider {
  return resolveSandboxProvider(env.DISPOSABL_SANDBOX_PROVIDER);
}

export function sandboxRefFor(userId: string): SandboxRef {
  return { ownerId: userId, key: `v2:${userId}:${SANDBOX_SNAPSHOT}` };
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function clampTimeoutSeconds(timeoutSeconds?: number, fallback = 300): number {
  return Math.max(5, Math.min(600, Math.floor(timeoutSeconds ?? fallback)));
}

export function wrapShellCommand(command: string, opts: { cwd?: string; pty?: boolean }): string {
  const cwdPrefix = opts.cwd?.trim() ? `cd -- ${shellSingleQuote(opts.cwd.trim())} || exit $?` : "";
  const prefix = [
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

export function redactSecrets(output: string, session: Record<string, string>): string {
  let clean = output;
  for (const raw of [
    ...Object.entries(session)
      .filter(([k]) => /(API_KEY|TOKEN)$/.test(k))
      .map(([, v]) => v),
    env.PARALLEL_API_KEY,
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
