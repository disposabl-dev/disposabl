import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { convex, github, provider } from "../schema";

export function forUser(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

const flow = { userId: v.id("users"), provider, stateHash: v.string() };

export const start = internalMutation({
  args: flow,
  returns: v.null(),
  handler: async (ctx, data) => {
    const previous = await ctx.db
      .query("connectionFlows")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", data.userId).eq("provider", data.provider))
      .unique();
    if (previous) await ctx.db.delete("connectionFlows", previous._id);
    const expiresAt = Date.now() + 10 * 60_000;
    const id = await ctx.db.insert("connectionFlows", { ...data, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.connections.flows.expire, { id });
    return null;
  },
});

export const expire = internalMutation({
  args: { id: v.id("connectionFlows") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get("connectionFlows", id);
    if (row && row.expiresAt <= Date.now()) await ctx.db.delete("connectionFlows", id);
    return null;
  },
});

async function activeFlow(
  ctx: QueryCtx,
  userId: Id<"users">,
  stateHash: string,
  source: typeof provider.type,
) {
  const row = await ctx.db
    .query("connectionFlows")
    .withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash))
    .unique();
  if (!row || row.userId !== userId || row.provider !== source || row.expiresAt <= Date.now()) {
    throw new ConvexError("Invalid or expired connection. Start again.");
  }
  return row;
}

export const check = internalMutation({
  args: flow,
  returns: v.null(),
  handler: async (ctx, { userId, provider, stateHash }) => {
    await activeFlow(ctx, userId, stateHash, provider);
    return null;
  },
});

export const finish = internalMutation({
  args: {
    userId: v.id("users"),
    stateHash: v.string(),
    connection: v.union(v.object({ github }), v.object({ convex })),
  },
  returns: v.null(),
  handler: async (ctx, { userId, stateHash, connection }) => {
    // Recheck after the provider call, in the same transaction as the upsert.
    const row = await activeFlow(ctx, userId, stateHash, "github" in connection ? "github" : "convex");
    const existing = await forUser(ctx, userId);
    if (existing) await ctx.db.patch("connections", existing._id, connection);
    else await ctx.db.insert("connections", { userId, ...connection });
    await ctx.db.delete("connectionFlows", row._id);
    return null;
  },
});
