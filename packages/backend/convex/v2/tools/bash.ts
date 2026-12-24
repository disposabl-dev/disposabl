"use node";

import type { FxHostTool } from "libfx";
import type { Id } from "../../_generated/dataModel";
import { env, type ActionCtx } from "../../_generated/server";
import {
  ensureSandbox,
  execSandbox,
  getSandboxProvider,
  trim,
  userRef,
  type SandboxProvider,
} from "../../agent/sandbox";

export type BashToolInput = {
  command: string;
  cwd?: string;
  timeoutSeconds?: number;
  pty?: boolean;
  transport?: "exec" | "ssh";
};

export type BashToolOutput = {
  provider: SandboxProvider;
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
};

export type CreateBashToolOptions = {
  ctx: ActionCtx;
  userId: string;
  threadId: string;
  isHalted?: () => Promise<boolean> | boolean;
};

const shellSingleQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

function redactSecrets(output: string): string {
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

export function createBashTool({
  ctx,
  userId,
  threadId,
  isHalted,
}: CreateBashToolOptions): FxHostTool<BashToolInput> {
  const provider = getSandboxProvider();
  const ref = userRef(userId);
  let readyPromise: Promise<{ ready: boolean; peachReady?: Promise<void> }> | null = null;

  const ensureReady = () => {
    if (!readyPromise) {
      readyPromise = ensureSandbox(
        ctx,
        userId as Id<"users">,
        threadId,
        ref,
        true,
        async () => Boolean(await isHalted?.()),
        () => {},
      ).catch((err) => {
        readyPromise = null;
        throw err;
      });
    }
    return readyPromise;
  };

  return {
    name: "bash",
    description:
      provider === "cubicle"
        ? 'Run a shell command in the user\'s persistent Linux Cubicle sandbox. Pass `cwd` to set the working directory, `pty: true` for interactive TTY commands, or `transport: "ssh"` when Cubicle SSH Gateway is enabled.'
        : "Run a shell command in the user's persistent Ubuntu Boat sandbox. Pass `cwd` to set the working directory or `pty: true` for commands that require a pseudo-TTY.",
    idempotent: false,
    writes: true,
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute via bash." },
        cwd: { type: "string", description: "Optional working directory to cd into before running." },
        timeoutSeconds: {
          type: "integer",
          description: "Command timeout in seconds (clamped to 5–600, default 300).",
        },
        pty: { type: "boolean", description: "Allocate a pseudo-TTY when required by the command." },
        transport: {
          type: "string",
          enum: ["exec", "ssh"],
          description: 'Execution transport on Cubicle ("exec" default, or "ssh").',
        },
      },
      required: ["command"],
    },
    async execute(
      { command, cwd, timeoutSeconds, pty, transport },
      { signal },
    ): Promise<BashToolOutput> {
      const stoppedResult = (): BashToolOutput => ({
        provider,
        exitCode: 130,
        timedOut: false,
        stdout: "",
        stderr: "Stopped before command started.",
      });
      const checkHalted = async () => {
        signal.throwIfAborted();
        return Boolean(await isHalted?.());
      };

      if (await checkHalted()) return stoppedResult();
      const sandbox = await ensureReady();
      if (!sandbox.ready || (await checkHalted())) return stoppedResult();

      if (sandbox.peachReady && /\bpeach\b/i.test(command)) {
        await sandbox.peachReady;
        if (await checkHalted()) return stoppedResult();
      }

      const fullCommand = cwd?.trim()
        ? `cd -- ${shellSingleQuote(cwd.trim())} || exit $?\n${command}`
        : command;

      const res = await execSandbox(ctx, ref, {
        command: fullCommand,
        timeoutSeconds,
        pty: Boolean(pty),
        transport: provider === "cubicle" && transport === "ssh" ? "ssh" : "exec",
        signal,
      });

      return {
        provider,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        stdout: trim(redactSecrets(res.stdout)),
        stderr: trim(redactSecrets(res.stderr)),
      };
    },
  };
}
