import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { mutation } from "../functions";
import { notificationStatusView, type NotificationStatusView } from "../lib/notifications";
import { platform as platformValidator } from "../states";

export const status = query({
  args: { appId: v.id("apps") },
  returns: v.union(notificationStatusView, v.null()),
  handler: async (ctx, { appId }): Promise<NotificationStatusView | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.notifications.internal.status, { userId, appId }) : null;
  },
});

export const enable = action({
  args: {
    appId: v.id("apps"),
    manifestPlatforms: v.optional(v.array(platformValidator)),
  },
  returns: notificationStatusView,
  handler: async (ctx, { appId, manifestPlatforms }): Promise<NotificationStatusView> =>
    ctx.runAction(internal.notifications.internal.enable, {
      userId: await requireUserId(ctx),
      appId,
      ...(manifestPlatforms !== undefined ? { manifestPlatforms } : {}),
    }),
});

export const disable = mutation({
  args: { appId: v.id("apps") },
  returns: notificationStatusView,
  handler: async (ctx, { appId }): Promise<NotificationStatusView> =>
    ctx.runMutation(internal.notifications.internal.disable, {
      userId: await requireUserId(ctx),
      appId,
    }),
});
