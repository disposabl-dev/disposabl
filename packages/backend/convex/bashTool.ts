import { createTool } from "@convex-dev/agent";
import { z } from "zod";
import { boat } from "./boat";

/**
 * Bash tool for the chat agent: runs one shell command in the
 * chat's Boat sandbox (full-root Ubuntu VM) via the @boatdev/convex
 * component's `exec`. The sandbox itself is created/resumed once at
 * generation start and stopped at the end (threads/index.ts) —
 * this tool only executes commands against it, deriving the
 * sandbox identity from the agent tool context (userId/threadId).
 *
 * Whole-token budget guardrails live here: command length cap,
 * per-command timeout, and output truncation for model context
 * (the component also bounds output server-side).
 */
const MAX_COMMAND_CHARS = 4_000;
const MAX_OUTPUT_CHARS = 8_000;
const COMMAND_TIMEOUT_SECONDS = 60;

function truncate(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  // Keep head + tail: command errors and final results live at the
  // end of long output (e.g. test runs), which head-only truncation
  // would lose — that tail is usually what the model needs.
  const head = Math.floor(MAX_OUTPUT_CHARS * 0.75);
  const tail = MAX_OUTPUT_CHARS - head;
  return `${text.slice(0, head)}\n…[middle truncated]…\n${text.slice(-tail)}`;
}

export const bashTool = createTool({
  description:
    "Run a bash command in this chat's persistent Boat sandbox (a real isolated Ubuntu VM created for this chat and paused between replies, so files persist across messages in this chat). Working directory resets between calls — use absolute paths or chain commands with && in a single call.",
  inputSchema: z.object({
    command: z
      .string()
      .min(1)
      .max(MAX_COMMAND_CHARS)
      .describe(
        'The bash command line to execute, e.g. "ls -la /home/user" or "echo hi > /home/user/a.txt && cat /home/user/a.txt".',
      ),
  }),
  execute: async (ctx, { command }): Promise<string> => {
    if (!ctx.userId || !ctx.threadId) {
      throw new Error("Bash tool requires a signed-in thread context");
    }
    const result = await boat.exec(ctx, {
      ownerId: ctx.userId,
      key: ctx.threadId,
      command,
      timeoutSeconds: COMMAND_TIMEOUT_SECONDS,
    });
    const sections = [
      `exitCode: ${result.exitCode ?? (result.timedOut ? "timeout" : "unknown")}`,
    ];
    if (result.timedOut) sections.push("timedOut: true");
    if (result.stdout) sections.push(`stdout:\n${truncate(result.stdout)}`);
    if (result.stderr) sections.push(`stderr:\n${truncate(result.stderr)}`);
    return sections.join("\n");
  },
});
