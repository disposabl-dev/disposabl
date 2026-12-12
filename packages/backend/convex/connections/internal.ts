import { v } from "convex/values";
import { internalAction, internalQuery } from "../../../disposabl-kit/server/functions";
import { internal } from "../_generated/api";
import { internalMutation } from "../_generated/server";
import { findAppConnection } from "../apps/connections";
import schema from "../schema";

export const get = internalQuery({
  platforms: true,
  args: { userId: v.id("users") },
  returns: v.union(v.null(), v.object({
    githubOwner: v.optional(v.string()), convexTeamId: v.optional(v.number()),
  })),
  handler: async (ctx, { userId }) => {
    const row = await findAppConnection(ctx, userId);
    return row ? { githubOwner: row.github?.owner, convexTeamId: row.convex?.teamId } : null;
  },
});

// The registry runs in Convex's default runtime. Only the verifier needs Node crypto.
export const credentials = {
  userId: v.id("users"),
  githubOwner: v.string(), githubToken: v.string(),
  convexTeamId: v.number(), convexToken: v.string(),
};

export const save = internalAction({
  platforms: { api: true },
  args: credentials,
  returns: v.null(),
  handler: (ctx, args): Promise<null> => ctx.runAction(internal.connections.verify.save, args),
});

export const store = internalMutation({
  args: schema.doc("connections").omit("_id", "_creationTime").fields,
  returns: v.null(),
  handler: async (ctx, data) => {
    const existing = await findAppConnection(ctx, data.userId);
    if (existing) await ctx.db.replace("connections", existing._id, data);
    else await ctx.db.insert("connections", data);
    return null;
  },
});
