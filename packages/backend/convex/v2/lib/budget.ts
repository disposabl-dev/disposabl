"use node";
import { createHash } from "node:crypto";
import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError } from "convex/values";
import { components, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";

const budget = new AIBudget(components.aiBudget);
type Admission = Parameters<typeof budget.begin>[1];
type Usage = Pick<
  Parameters<typeof budget.settle>[1],
  | "costNanos"
  | "promptTokens"
  | "completionTokens"
  | "cachedTokens"
  | "cachedWriteTokens"
  | "responseText"
  | "error"
>;

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const outstanding = await ctx.runQuery(internal.v2.billing.outstanding, { userId, now: Date.now() });
  const balance = await ctx.runAction(internal.stores.checkCredits, { userId });
  if (!balance.enabled) return;
  if (!balance.allowed || balance.balance <= outstanding)
    throw new ConvexError("Out of credits. Add credits to continue.");
}

// This runs at the provider boundary, including libfx compaction and search fallbacks.
export async function reserve(ctx: ActionCtx, args: Admission & { userId: string }) {
  const userId = args.userId as Id<"users">;
  await checkCredits(ctx, userId);
  const start = Date.now();
  const idempotencyKey =
    args.idempotencyKey && args.idempotencyKey.length > 128
      ? createHash("sha256").update(args.idempotencyKey).digest("hex")
      : args.idempotencyKey;
  const admission = await budget.begin(ctx, { ...args, idempotencyKey });
  if (!admission.allowed) throw new ConvexError(admission.reason || "AI budget limit reached.");
  if (admission.reused) throw new ConvexError("This provider request has already started.");
  let result: Promise<unknown> | undefined;
  return async (usage: Usage) => {
    result ??= ctx.runMutation(internal.v2.billing.settle, {
      userId,
      requestId: admission.requestId,
      latencyMs: Date.now() - start,
      ...usage,
      error: usage.error?.slice(0, 400),
    });
    try {
      await result;
    } catch {
      throw new ConvexError("Could not settle usage. Generation stopped.");
    }
  };
}
