import { uploadResult } from "@disposabl/kit/server/files/schema.js";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components } from "./_generated/api";
import { action, mutation } from "./_generated/server";

export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  returns: uploadResult,
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.generateUploadUrl, { ...args, userId: await requireUserId(ctx) }),
});

/** Pass the POST response’s storageId for immediate access. Later reads and PUTs need only fileId. */
export const getFile = action({
  args: { fileId: v.string(), storageId: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.getFile, { ...args, userId: await requireUserId(ctx) }),
});
