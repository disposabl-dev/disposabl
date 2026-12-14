import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { action, query } from "../_generated/server";
import { createApp, createFields, deleteApp, deleteFields, deleteResult } from "./actions";
import { getAppResult, getAppWithDeployments } from "./internal";

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});

const remove = action({
  args: deleteFields,
  returns: deleteResult,
  handler: async (ctx, args) => deleteApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});

export { remove as delete };

export const get = query({
  args: { appId: v.id("apps") },
  returns: getAppResult,
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? getAppWithDeployments(ctx, userId, appId) : null;
  },
});
