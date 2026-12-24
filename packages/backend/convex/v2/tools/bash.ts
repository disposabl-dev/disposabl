"use node";

import type { FxHostTool } from "libfx";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { boatRef, ensureBoat, execBoat } from "../lib/boat";
import { cubicleRef, ensureCubicle, execCubicle } from "../lib/cubicle";
import {
  getSandboxProvider,
  redactSecrets,
  trimOutput,
  type EnsureSandboxResult,
  type SandboxProvider,
} from "../lib/sandboxCommon";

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

export function createBashTool({
  ctx,
  userId,
  isHalted,
}: CreateBashToolOptions): FxHostTool<BashToolInput> {
  const provider = getSandboxProvider();
  const ref = provider === "cubicle" ? cubicleRef(userId) : boatRef(userId);
  const typedUserId = userId as Id<"users">;
  let readyPromise: Promise<EnsureSandboxResult> | null = null;

  const ensureReady = () => {
    if (!readyPromise) {
      const opts = {
        userId: typedUserId,
        ref,
        check: true,
        isHalted: async () => Boolean(await isHalted?.()),
      };
      readyPromise = (
        provider === "cubicle" ? ensureCubicle(ctx, opts) : ensureBoat(ctx, opts)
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

      const res =
        provider === "cubicle"
          ? await execCubicle(ctx, ref, {
              command,
              cwd,
              timeoutSeconds,
              pty: Boolean(pty),
              transport: transport === "ssh" ? "ssh" : "exec",
              signal,
            })
          : await execBoat(ctx, ref, {
              command,
              cwd,
              timeoutSeconds,
              pty: Boolean(pty),
            });

      return {
        provider,
        exitCode: res.exitCode,
        timedOut: res.timedOut,
        stdout: trimOutput(redactSecrets(res.stdout)),
        stderr: trimOutput(redactSecrets(res.stderr)),
      };
    },
  };
}
