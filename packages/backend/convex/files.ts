import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import { action, mutation, type ActionCtx, type MutationCtx } from "./_generated/server";
import { getCurrentUser } from "./users";

async function requireUserId(ctx: MutationCtx | ActionCtx) {
  const user = await getCurrentUser(ctx);
  if (!user) throw new ConvexError("Sign in required");
  return user._id;
}

export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.generateUploadUrl, { ...args, userId: await requireUserId(ctx) }),
});

export const completeUpload = action({
  args: { fileId: v.string(), storageId: v.optional(v.string()) },
  handler: async (ctx, args) =>
    ctx.runAction(components.files.lib.completeUpload, { ...args, userId: await requireUserId(ctx) }),
});

export const getFile = mutation({
  args: { fileId: v.string() },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.getFile, { ...args, userId: await requireUserId(ctx) }),
});
