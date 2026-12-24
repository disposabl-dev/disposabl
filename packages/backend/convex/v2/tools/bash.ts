"use node";
import type { FxHostTool } from "libfx";
import { createShell, type ShellOptions } from "../lib/sandbox";
import { getSandboxProvider } from "../lib/sandboxCommon";
export type BashToolInput = {
  command: string;
  cwd?: string;
  timeoutSeconds?: number;
  pty?: boolean;
  transport?: "exec" | "ssh";
};

export function createBashTool(options: ShellOptions): FxHostTool<BashToolInput> {
  const provider = getSandboxProvider();
  const run = createShell(options);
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

    execute: (input, { signal }) => run(input, signal),
  };
}
