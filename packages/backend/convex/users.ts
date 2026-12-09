import { v } from "convex/values";
import { components } from "./_generated/api";
import { internalMutation, query } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { ai } from "./ai";
import { authenticationEnabled } from "./authSettings";

// Creates a `users` row for a new account and returns its id. Convex Auth
// calls this when someone signs up.
export const createUser = internalMutation({
  args: {
    method: v.object({
      name: v.literal("usernamePassword"),
      profile: v.object({}),
    }),
  },
  returns: v.id("users"),
  handler: async (ctx) => {
    return await ctx.db.insert("users", {});
  },
});

/** Current signed-in user for the sidebar footer (username/password accounts). */
export const viewer = query({
  args: {},
  returns: v.union(v.object({ name: v.string() }), v.null()),
  handler: async (ctx) => {
    if (!authenticationEnabled()) return null;
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const username = await ctx.runQuery(
      components.authUsername.public.getUsername,
      { userId },
    );
    return { name: username ?? "User" };
  },
});

/**
 * Current user's AI spend, read straight from the ai-budget
 * component's per-user rollup bucket (`ai.users.get`) — the component
 * prices and accumulates every generation; this query only reads its
 * totals, so cost stays realtime without any app-side calculation or
 * storage. Amounts are integer nanodollars (1 USD = 1e9); the client
 * presents spend as "Credits Used" (100× the dollar cost, 2 decimals)
 * because raw per-message spend is fractions of a cent. Signed-out
 * callers get zeros.
 */
export const myUsage = query({
  args: {},
  returns: v.object({
    totalSpendNanos: v.number(),
    spendTodayNanos: v.number(),
    spendThisMonthNanos: v.number(),
    totalRequests: v.number(),
    totalTokens: v.number(),
  }),
  handler: async (ctx) => {
    const zeros = {
      totalSpendNanos: 0,
      spendTodayNanos: 0,
      spendThisMonthNanos: 0,
      totalRequests: 0,
      totalTokens: 0,
    };
    const userId = await getAuthUserId(ctx);
    if (!userId) return zeros;
    const bucket = await ai.users.get(ctx, { userId: String(userId) });
    if (!bucket) return zeros;
    return {
      totalSpendNanos: bucket.totalSpendNanos,
      spendTodayNanos: bucket.spendTodayNanos,
      spendThisMonthNanos: bucket.spendThisMonthNanos,
      totalRequests: bucket.totalRequests,
      totalTokens: bucket.totalTokens,
    };
  },
});
