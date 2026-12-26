import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { action, query } from "../../_generated/server";
import { v2PublishStore } from "../../states";
import { getAppPublishingView, publishStatusView, type PublishStatusView } from "./internal";

export const get = query({
  args: { appId: v.id("v2Apps") },
  returns: v.union(publishStatusView, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? getAppPublishingView(ctx, userId, appId) : null;
  },
});

export const publish = action({
  args: {
    appId: v.id("v2Apps"),
    store: v.optional(v2PublishStore),
  },
  returns: publishStatusView,
  handler: async (ctx, { appId, store }): Promise<PublishStatusView> =>
    ctx.runAction(internal.v2.appPublishing.internal.publish, {
      userId: await requireUserId(ctx),
      appId,
      store,
    }),
});
