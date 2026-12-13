import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { action, internalQuery, mutation, type QueryCtx } from "./_generated/server";

async function userId(ctx: QueryCtx) {
  const id = await getAuthUserId(ctx);
  if (!id || !(await ctx.db.get("users", id))) throw new ConvexError("Sign in required");
  return id;
}

export const currentUser = internalQuery({ args: {}, handler: userId });

export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.generateUploadUrl, { ...args, userId: await userId(ctx) }),
});

export const completeUpload = action({
  args: { fileId: v.string(), storageId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<string> =>
    ctx.runAction(components.files.lib.completeUpload, {
      ...args,
      userId: await ctx.runQuery(internal.files.currentUser),
    }),
});

export const getFile = mutation({
  args: { fileId: v.string() },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.getFile, { ...args, userId: await userId(ctx) }),
});
