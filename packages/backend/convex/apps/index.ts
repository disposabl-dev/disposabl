import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { action, query } from "../_generated/server";
import { latestDeployments } from "../deployments/internal";
import schema from "../schema";
import { createApp, createFields } from "./actions";
import { getOwnedApp } from "./internal";

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(
    v.object({ app: schema.doc("apps"), deployments: v.array(schema.doc("deployments")) }),
    v.null(),
  ),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    return { app, deployments: await latestDeployments(ctx, appId) };
  },
});
