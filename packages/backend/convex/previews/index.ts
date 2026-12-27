import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { getOwnedPreview, previewEntry, type PreviewEntry } from "./internal";

export const get = query({
  args: { previewId: v.id("previews") },
  returns: v.union(previewEntry, v.null()),
  handler: async (ctx, { previewId }): Promise<PreviewEntry | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? getOwnedPreview(ctx, userId, previewId) : null;
  },
});

export const list = query({
  args: { appId: v.id("apps") },
  returns: v.array(previewEntry),
  handler: async (ctx, { appId }): Promise<PreviewEntry[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.previews.internal.list, { userId, appId }) : [];
  },
});

export const resume = action({
  args: { previewId: v.id("previews") },
  returns: previewEntry,
  handler: async (ctx, { previewId }): Promise<PreviewEntry> =>
    ctx.runAction(internal.previews.internal.resume, {
      userId: await requireUserId(ctx),
      previewId,
    }),
});
