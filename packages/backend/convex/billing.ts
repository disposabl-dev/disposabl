import { AIBudget } from "@convex-dev/ai-budget";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { status as paymentStatus, type Status as PaymentStatus } from "@disposabl/kit/server/payments/config";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, query, type ActionCtx } from "./_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
export const OUT_OF_CREDITS_MESSAGE = "Out of credits. Add credits to continue.";
export const budget = new AIBudget(components.aiBudget);

export const toCredits = (nanos: number) =>
  nanos > 0 ? Math.max(1e-6, Math.round((nanos / CREDIT) * 1e6) / 1e6) : 0;

export const roundCredits = (credits: number) =>
  Number.isFinite(credits) && credits > 0 ? Math.round(credits) : 0;

const balanceSource = v.union(v.literal("apple"), v.literal("google"), v.literal("web"), v.null());
const balanceKind = v.union(v.literal("read"), v.literal("debit"));
type BalanceKind = "read" | "debit";

function shouldAcceptBalance(
  existing: { credits: number; kind: BalanceKind; startedAt: number; updatedAt: number },
  incoming: { credits: number; kind: BalanceKind; startedAt: number; completedAt: number },
): boolean {
  // 1. Incoming started after existing finished -> strictly newer.
  if (incoming.startedAt >= existing.updatedAt) return true;
  // 2. Incoming finished before existing started -> strictly older.
  if (incoming.completedAt < existing.startedAt) return false;
  // 3. Intervals overlap:
  //    - Debits take precedence over overlapping reads so a slow debit is never dropped by a
  //      refresh that observed the pre-debit balance, and a slow read cannot clobber a debit.
  if (incoming.kind !== existing.kind) return incoming.kind === "debit";
  //    - Between two overlapping debits, the lower balance reflects both debits.
  if (incoming.kind === "debit") return incoming.credits <= existing.credits;
  //    - Between two overlapping reads, prefer the one that started (or finished) later.
  return (
    incoming.startedAt > existing.startedAt ||
    (incoming.startedAt === existing.startedAt && incoming.completedAt >= existing.updatedAt)
  );
}

export const recordBalance = internalMutation({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    plan: v.optional(v.union(v.string(), v.null())),
    source: v.optional(balanceSource),
    kind: balanceKind,
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, credits, plan, source, kind, startedAt, completedAt }) => {
    if (!Number.isFinite(credits)) return null;
    if (!(await ctx.db.get("users", userId))) return null;
    const clamped = Math.max(0, credits);
    const finishedAt = Math.max(startedAt, completedAt ?? Date.now());
    const existing = await ctx.db
      .query("liveBalances")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!existing) {
      await ctx.db.insert("liveBalances", {
        userId,
        credits: clamped,
        ...(plan !== undefined ? { plan } : {}),
        ...(source !== undefined ? { source } : {}),
        kind,
        startedAt,
        updatedAt: finishedAt,
      });
      return null;
    }
    const patch: {
      credits?: number;
      plan?: string | null;
      source?: "apple" | "google" | "web" | null;
      kind?: BalanceKind;
      startedAt?: number;
      updatedAt?: number;
    } = {};
    if (shouldAcceptBalance(existing, { credits: clamped, kind, startedAt, completedAt: finishedAt })) {
      patch.credits = clamped;
      patch.kind = kind;
      patch.startedAt = Math.max(existing.startedAt, startedAt);
      patch.updatedAt = Math.max(existing.updatedAt, finishedAt);
      if (plan !== undefined) patch.plan = plan;
      if (source !== undefined) patch.source = source;
    } else {
      if (existing.plan === undefined && plan !== undefined) patch.plan = plan;
      if (existing.source === undefined && source !== undefined) patch.source = source;
    }
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch("liveBalances", existing._id, patch);
    }
    return null;
  },
});

export const liveBalance = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      credits: v.number(),
      plan: v.optional(v.union(v.string(), v.null())),
      source: v.optional(balanceSource),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const row = await ctx.db
      .query("liveBalances")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return null;
    return {
      credits: roundCredits(row.credits),
      ...(row.plan !== undefined ? { plan: row.plan } : {}),
      ...(row.source !== undefined ? { source: row.source } : {}),
      updatedAt: row.updatedAt,
    };
  },
});

export const current = action({
  args: {},
  returns: paymentStatus,
  handler: async (ctx): Promise<PaymentStatus> => {
    const userId = await requireUserId(ctx);
    const startedAt = Date.now();
    const res = await ctx.runAction(internal.payments.balance, { userId });
    const completedAt = Date.now();
    await ctx
      .runMutation(internal.billing.recordBalance, {
        userId,
        credits: res.credits,
        plan: res.plan,
        source: res.source,
        kind: "read",
        startedAt,
        completedAt,
      })
      .catch(() => {});
    return {
      credits: roundCredits(res.credits),
      plan: res.plan,
      source: res.source,
      sandbox: res.sandbox,
      apple: res.apple,
      google: res.google,
    };
  },
});

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const startedAt = Date.now();
  const balance = await ctx.runAction(internal.payments.checkCredits, { userId, required: 1e-6 });
  const completedAt = Date.now();
  if (balance.enabled) {
    await ctx
      .runMutation(internal.billing.recordBalance, {
        userId,
        credits: balance.balance,
        ...(!balance.allowed ? { plan: balance.plan } : {}),
        kind: "read",
        startedAt,
        completedAt,
      })
      .catch(() => {});
  }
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
      const startedAt = Date.now();
      const deducted = await ctx.runAction(internal.payments.deductCredits, {
        userId,
        credits,
        idempotencyKey: `v2:${userId}:${key}`,
        properties: { kind },
      });
      const completedAt = Date.now();
      if (deducted.enabled && deducted.balance !== null) {
        await ctx
          .runMutation(internal.billing.recordBalance, {
            userId,
            credits: deducted.balance,
            kind: "debit",
            startedAt,
            completedAt,
          })
          .catch(() => {});
      }
    } catch {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 2_000 * 2 ** attempt), internal.billing.retryDeduct, {
        userId,
        credits,
        key,
        kind,
        attempt: attempt + 1,
      });
    }
  },
});

export const cancelDelivery = internalMutation({
  args: { jobId: v.id("_scheduled_functions") },
  handler: async (ctx, { jobId }) => {
    const job = await ctx.db.system.get("_scheduled_functions", jobId);
    if (job?.state.kind === "pending") await ctx.scheduler.cancel(jobId);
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
    const req = await ctx.runQuery(components.aiBudget.lib.getRequest, { requestId: args.requestId });
    if (!req || req.userId !== userId) throw new ConvexError("Unknown usage request.");
    if (req.status !== "pending" && !req.reservationExpired) return { costNanos: 0, jobId: null };
    const { costNanos } = await budget.settle(ctx, args);
    const credits = toCredits(costNanos);
    if (!credits) return { costNanos, jobId: null };
    // Schedule durable debit delivery atomically with budget.settle so an action crash/timeout cannot lose the charge.
    const jobId: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(15_000, internal.billing.retryDeduct, {
      userId,
      credits,
      key: args.requestId,
      kind: "ai",
    });
    return { costNanos, jobId };
  },
});

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  "costNanos" | "promptTokens" | "completionTokens" | "cachedTokens" | "cachedWriteTokens" | "responseText" | "error"
>;

export async function reserve(
  ctx: ActionCtx,
  args: Admission & { userId: string; allowDeferredDebit?: boolean },
) {
  const { allowDeferredDebit = false, ...admissionArgs } = args;
  const userId = admissionArgs.userId as Id<"users">;
  await checkCredits(ctx, userId);
  const start = Date.now();
  const idempotencyKey =
    admissionArgs.idempotencyKey && admissionArgs.idempotencyKey.length > 128
      ? Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(admissionArgs.idempotencyKey))),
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
        const startedAt = Date.now();
        const deducted = await ctx.runAction(internal.payments.deductCredits, {
          userId,
          credits,
          idempotencyKey: `v2:${userId}:${admission.requestId}`,
          properties: { kind: "ai" },
        });
        const completedAt = Date.now();
        if (deducted.enabled && deducted.balance !== null) {
          await ctx
            .runMutation(internal.billing.recordBalance, {
              userId,
              credits: deducted.balance,
              kind: "debit",
              startedAt,
              completedAt,
            })
            .catch(() => {});
        }
      } catch {
        // Usage is already durably settled and retryDeduct is scheduled; callers that still need to
        // deliver an already-paid artifact (e.g. saving a generated image) can opt into deferred debit.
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
