import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { action, query } from "../../_generated/server";
import { getOwnedV2Preview, v2PreviewEntry, type V2PreviewEntry } from "./internal";

export const get = query({
  args: { previewId: v.id("v2Previews") },
  returns: v.union(v2PreviewEntry, v.null()),
  handler: async (ctx, { previewId }): Promise<V2PreviewEntry | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? getOwnedV2Preview(ctx, userId, previewId) : null;
  },
});

export const list = query({
  args: { appId: v.id("v2Apps") },
  returns: v.array(v2PreviewEntry),
  handler: async (ctx, { appId }): Promise<V2PreviewEntry[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.v2.previews.internal.list, { userId, appId }) : [];
  },
});

export const resume = action({
  args: { previewId: v.id("v2Previews") },
  returns: v2PreviewEntry,
  handler: async (ctx, { previewId }): Promise<V2PreviewEntry> =>
    ctx.runAction(internal.v2.previews.internal.resume, { userId: await requireUserId(ctx), previewId }),
});
