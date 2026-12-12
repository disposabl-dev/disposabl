import { tool } from "ai";
import { z } from "zod";
import type { ActionCtx } from "./_generated/server";
import { boat, ensureSandboxReady } from "./boat";

function truncate(text: string) {
  return text.length <= 8_000 ? text : text.slice(0, 6_000) + "\n…[truncated]…\n" + text.slice(-2_000);
}

// One closure per generation. Concurrent calls share startup and text-only replies never start a VM.
export function sandbox(ctx: ActionCtx, ownerId: string, key: string, running: () => Promise<boolean>) {
  const ref = { ownerId, key };
  let ready: Promise<void> | undefined;
  const bash = tool({
    description: "Run one command in the agent's persistent Ubuntu sandbox.",
    inputSchema: z.object({ command: z.string().min(1).max(4_000) }),
    execute: async ({ command }, { abortSignal }) => {
      abortSignal?.throwIfAborted();
      await (ready ??= ensureSandboxReady(ctx, ref));
      if (!await running()) throw new Error("Stopped by user");
      const { exitCode, timedOut, stdout, stderr } = await boat.exec(ctx, {
        ...ref, command, timeoutSeconds: 60,
      });
      return { exitCode: exitCode ?? null, timedOut: !!timedOut, stdout: truncate(stdout ?? ""), stderr: truncate(stderr ?? "") };
    },
  });
  return {
    bash,
    async stop() {
      if (!ready) return;
      // Boat's TTL also stops the VM if this action is interrupted.
      await boat.stop(ctx, ref).catch(() => console.warn("Failed to pause agent sandbox", key));
    },
  };
}
