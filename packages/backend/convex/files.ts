import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  type QueryCtx,
} from "./_generated/server";

async function requireUser(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId || !(await ctx.db.get("users", userId))) {
    throw new ConvexError("Sign in required");
  }
  return userId;
}

export const currentUser = internalQuery({
  args: {},
  returns: v.id("users"),
  handler: requireUser,
});

export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  returns: v.object({
    fileId: v.string(),
    method: v.union(v.literal("POST"), v.literal("PUT")),
    url: v.string(),
    contentType: v.string(),
  }),
  handler: async (ctx, args) =>
    await ctx.runMutation(components.files.lib.generateUploadUrl, {
      ...args,
      userId: await requireUser(ctx),
    }),
});

export const completeUpload = action({
  args: { fileId: v.string(), storageId: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const userId = await ctx.runQuery(internal.files.currentUser);
    return await ctx.runAction(components.files.lib.completeUpload, {
      ...args,
      userId,
    });
  },
});

export const getFile = mutation({
  args: { fileId: v.string() },
  returns: v.string(),
  handler: async (ctx, args) =>
    await ctx.runMutation(components.files.lib.getFile, {
      ...args,
      userId: await requireUser(ctx),
    }),
});

// Call in the same mutation that deletes the user row.
export const deleteUserFiles = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, args) =>
    await ctx.runMutation(components.files.cleanup.deleteUserFiles, args),
});
