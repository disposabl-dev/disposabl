import { actionGeneric, mutationGeneric } from "convex/server";
import { v } from "convex/values";
import type { ComponentApi } from "../files/_generated/component";
import { uploadResult } from "../files/schema";
import { requireUserId } from "./auth";

export function fileApi(files: ComponentApi) {
  return {
    generateUploadUrl: mutationGeneric({
      args: { contentType: v.optional(v.string()) },
      returns: uploadResult,
      handler: async (ctx, args) =>
        ctx.runMutation(files.lib.generateUploadUrl, { ...args, userId: await requireUserId(ctx) }),
    }),
    /** Pass the POST response’s storageId for immediate access. Later reads need only fileId. */
    getFile: actionGeneric({
      args: { fileId: v.string(), storageId: v.optional(v.string()) },
      returns: v.string(),
      handler: async (ctx, args) => {
        const userId = await requireUserId(ctx);
        if (args.storageId === undefined) {
          return (await ctx.runQuery(files.lib.fileInfo, { fileId: args.fileId, userId })).url;
        }
        return ctx.runMutation(files.lib.getFile, { ...args, userId });
      },
    }),
  };
}
