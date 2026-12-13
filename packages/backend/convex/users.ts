import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";

export async function getCurrentUser(ctx: QueryCtx | ActionCtx): Promise<Doc<"users"> | null> {
  // Actions need a query to read the user row.
  if (!("db" in ctx)) return ctx.runQuery(internal.users.currentUser);
  const id = await getAuthUserId(ctx);
  return id ? ctx.db.get("users", id) : null;
}

export const currentUser = internalQuery({ args: {}, handler: getCurrentUser });

/**
 * Create the user row for a new password account and return its id. This
 * example keeps no data in the row, but your app can put a profile here.
 */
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
