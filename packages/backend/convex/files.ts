import { getAuthUserId } from "@convex-dev/auth/server";
import { fileApi } from "@disposabl/kit/server/lib/files";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { action } from "./_generated/server";

const base = fileApi(components.files);
export const { generateUploadUrl } = base;

export const getFile = action({
  args: { fileId: v.string(), storageId: v.optional(v.string()), appId: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, { fileId, storageId, appId }): Promise<string> => {
    const userId = await getAuthUserId({
      auth: ctx.auth,
      runQuery: (query, ...[args]) => ctx.runQuery(query, args),
    });
    if (userId) {
      try {
        if (storageId === undefined) {
          return await ctx.runQuery(components.files.lib.getFileUrl, { fileId, userId });
        }
        return await ctx.runMutation(components.files.lib.getFile, { fileId, storageId, userId });
      } catch (err) {
        if (!appId) throw err;
      }
    }
    if (!appId) throw new ConvexError("Sign in to download this build.");
    const resolved = await ctx.runQuery(internal.deployments.internal.resolveDownloadOwner, {
      fileId,
      appId,
      userId,
    });
    if (resolved?.kind === "auth_required")
      throw new ConvexError("Sign in to download this build.");
    if (resolved?.kind !== "ok") throw new ConvexError("Build unavailable.");
    return await ctx.runQuery(components.files.lib.getFileUrl, {
      fileId,
      userId: resolved.ownerId,
    });
  },
});
