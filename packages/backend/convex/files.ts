import { fileApi } from "@disposabl/kit/server/lib/files";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { action } from "./_generated/server";

export const { generateUploadUrl } = fileApi(components.files);

/**
 * Returns a fresh short-lived download URL.
 * Fast path: caller owns the file (covers chat attachments and owned builds).
 * Shared path: caller is an invited read-only member of the app that owns this build artifact.
 */
export const getFile = action({
  args: {
    fileId: v.string(),
    storageId: v.optional(v.string()),
    appId: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, { fileId, storageId, appId }): Promise<string> => {
    const userId = await requireUserId(ctx);
    if (storageId !== undefined) {
      return ctx.runMutation(components.files.lib.getFile, { fileId, storageId, userId });
    }
    try {
      const owned = await ctx.runQuery(components.files.lib.fileInfo, { fileId, userId });
      return owned.url;
    } catch {
      const ownerUserId = await ctx.runQuery(internal.apps.sharing.resolveAuthorizedFileOwner, {
        userId,
        fileId,
        ...(appId !== undefined ? { appId } : {}),
      });
      if (!ownerUserId) throw new ConvexError("File not found");
      const shared = await ctx.runQuery(components.files.lib.fileInfo, {
        fileId,
        userId: ownerUserId,
      });
      return shared.url;
    }
  },
});
