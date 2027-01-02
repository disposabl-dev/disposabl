import { AIBudget } from "@convex-dev/ai-budget";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, query, type ActionCtx } from "./_generated/server";
import { analytics } from "./analytics/runtime";
import { extractUsageEventMetadata, recordUsageEvent } from "./usage";

export const CREDIT = 10_000_000,
  MAX_RETRY_DEDUCT_ATTEMPTS = 12,
  OUT_OF_CREDITS_MESSAGE = "Out of credits. Add credits to continue.";
export const budget = new AIBudget(components.aiBudget);
export const toCredits = (nanos: number) =>
  nanos > 0 ? Math.max(1e-6, Math.round((nanos / CREDIT) * 1e6) / 1e6) : 0;

export const usageVersion = query({
  args: {},
  returns: v.union(v.string(), v.null()),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const billed = (await budget.requests.list(ctx, { userId, limit: 5 })).filter(
      (r) => r.finishedAt !== undefined && (r.costNanos ?? 0) > 0,
    );
    return billed.length ? billed.map((r) => `${r._id}:${r.costNanos}`).join(",") : null;
  },
});

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const balance = await ctx.runAction(internal.payments.checkCredits, { userId, required: 1e-6 });
  if (balance.enabled && !balance.allowed && balance.balance <= 0)
    throw new ConvexError(OUT_OF_CREDITS_MESSAGE);
  return balance;
}

export const retryDeduct = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    key: v.string(),
    kind: v.union(v.literal("ai"), v.literal("compute")),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, { userId, credits, key, kind, attempt = 0 }): Promise<void> => {
    try {
      await ctx.runAction(internal.payments.deductCredits, {
        userId,
        credits,
        idempotencyKey: `v2:${userId}:${key}`,
        properties: { kind },
      });
    } catch (err) {
      if (attempt + 1 >= MAX_RETRY_DEDUCT_ATTEMPTS)
        return void console.error(
          `[billing] retryDeduct permanently failed after ${attempt + 1} attempts (userId=${userId}, key=${key}, kind=${kind}, credits=${credits}):`,
          err,
        );
      await ctx.scheduler.runAfter(
        Math.min(3_600_000, 2_000 * 2 ** attempt),
        internal.billing.retryDeduct,
        { userId, credits, key, kind, attempt: attempt + 1 },
      );
    }
  },
});

export const cancelDelivery = internalMutation({
  args: { jobId: v.id("_scheduled_functions") },
  handler: async (ctx, { jobId }) => {
    if ((await ctx.db.system.get("_scheduled_functions", jobId))?.state.kind === "pending")
      await ctx.scheduler.cancel(jobId);
  },
});

export const settle = internalMutation({
  args: {
    userId: v.id("users"),
    requestId: v.string(),
    latencyMs: v.number(),
    costNanos: v.optional(v.number()),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedTokens: v.optional(v.number()),
    cachedWriteTokens: v.optional(v.number()),
    responseText: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { userId, ...args },
  ): Promise<{ costNanos: number; jobId: Id<"_scheduled_functions"> | null }> => {
    const req = await ctx.runQuery(components.aiBudget.lib.getRequest, {
      requestId: args.requestId,
    });
    if (!req || req.userId !== userId) throw new ConvexError("Unknown usage request.");
    if (req.status !== "pending" && !req.reservationExpired) return { costNanos: 0, jobId: null };
    const { costNanos } = await budget.settle(ctx, args),
      credits = toCredits(costNanos);
    const meta = extractUsageEventMetadata(req);
    if (meta.kind === "ai" && analytics.enabled) {
      const account = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      if (account?.analyticsOptOut !== true) {
        await analytics
          .captureAiGeneration(ctx, {
            distinctId: String(userId),
            traceId: meta.threadId ?? args.requestId,
            spanId: args.requestId,
            ...(meta.purpose ? { spanName: meta.purpose } : {}),
            model: meta.model,
            ...(args.promptTokens !== undefined ? { inputTokens: args.promptTokens } : {}),
            ...(args.completionTokens !== undefined ? { outputTokens: args.completionTokens } : {}),
            ...(args.cachedTokens !== undefined ? { cachedInputTokens: args.cachedTokens } : {}),
            ...(args.cachedWriteTokens !== undefined
              ? { cacheCreationInputTokens: args.cachedWriteTokens }
              : {}),
            latencySeconds: Math.max(0, args.latencyMs) / 1000,
            totalCostUsd: costNanos / 1e9,
            isError: Boolean(args.error),
            ...(args.error ? { error: args.error } : {}),
            properties: {
              kind: "ai",
              credits,
              ...(meta.appId ? { app_id: meta.appId } : {}),
              ...(meta.actionName ? { action_name: meta.actionName } : {}),
            },
          })
          .catch(() => {});
      }
    }
    if (!credits) return { costNanos, jobId: null };
    const tokens = (args.promptTokens ?? 0) + (args.completionTokens ?? 0);
    await recordUsageEvent(ctx, {
      userId,
      requestId: args.requestId,
      ...meta,
      costNanos,
      ...(tokens > 0 ? { tokens } : {}),
      finishedAt: Date.now(),
    });
    return {
      costNanos,
      jobId: await ctx.scheduler.runAfter(15_000, internal.billing.retryDeduct, {
        userId,
        credits,
        key: args.requestId,
        kind: "ai",
      }),
    };
  },
});

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  | "costNanos"
  | "promptTokens"
  | "completionTokens"
  | "cachedTokens"
  | "cachedWriteTokens"
  | "responseText"
  | "error"
>;

export async function reserve(
  ctx: ActionCtx,
  args: Admission & { userId: string; allowDeferredDebit?: boolean },
) {
  const { allowDeferredDebit = false, ...admissionArgs } = args,
    userId = admissionArgs.userId as Id<"users">;
  await checkCredits(ctx, userId);
  const start = Date.now();
  const idempotencyKey =
    admissionArgs.idempotencyKey && admissionArgs.idempotencyKey.length > 128
      ? Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(admissionArgs.idempotencyKey),
            ),
          ),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("")
      : admissionArgs.idempotencyKey;
  const admission = await budget.begin(ctx, { ...admissionArgs, idempotencyKey });
  if (!admission.allowed) throw new ConvexError(admission.reason || "AI budget limit reached.");
  if (admission.reused) throw new ConvexError("This provider request has already started.");
  let result: Promise<void> | undefined;
  return async (settled: SettleUsage) => {
    result ??= (async () => {
      const { costNanos, jobId } = await ctx.runMutation(internal.billing.settle, {
        userId,
        requestId: admission.requestId,
        latencyMs: Date.now() - start,
        ...settled,
        error: settled.error?.slice(0, 400),
      });
      const credits = toCredits(costNanos);
      if (!credits) return;
      try {
        await ctx.runAction(internal.payments.deductCredits, {
          userId,
          credits,
          idempotencyKey: `v2:${userId}:${admission.requestId}`,
          properties: { kind: "ai" },
        });
      } catch {
        if (allowDeferredDebit) return;
        throw new ConvexError("Billing service temporarily unavailable. Please retry.");
      }
      if (jobId) await ctx.runMutation(internal.billing.cancelDelivery, { jobId }).catch(() => {});
    })();
    try {
      await result;
    } catch (err) {
      if (err instanceof ConvexError) throw err;
      throw new ConvexError("Could not settle usage. Generation stopped.");
    }
  };
}
