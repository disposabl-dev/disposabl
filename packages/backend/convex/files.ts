import { v } from "convex/values";
import { components } from "./_generated/api";
import { mutation } from "./_generated/server";
import { requireUserId } from "./lib/auth";

export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.generateUploadUrl, { ...args, userId: await requireUserId(ctx) }),
});

/** After a Convex POST, pass its storageId once to attach the upload. A successful PUT needs only fileId. */
export const getFile = mutation({
  args: { fileId: v.string(), storageId: v.optional(v.string()) },
  handler: async (ctx, args) =>
    ctx.runMutation(components.files.lib.getFile, { ...args, userId: await requireUserId(ctx) }),
});
