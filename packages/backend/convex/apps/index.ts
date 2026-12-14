import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, query, type QueryCtx } from "../_generated/server";
import { deploymentHistory, historyFields } from "../deployments";
import schema from "../schema";
import { createFields } from "./actions";

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> =>
    ctx.runAction(internal.apps.actions.create, { ...args, userId: await requireUserId(ctx) }),
});

export async function getOwnedApp(ctx: QueryCtx, appId: Id<"apps">) {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

export const get = query({
  args: { appId: v.id("apps"), cursor: v.optional(v.string()) },
  returns: v.union(v.object({ app: schema.doc("apps"), ...historyFields }), v.null()),
  handler: async (ctx, { appId, cursor }) => {
    const app = await getOwnedApp(ctx, appId);
    if (!app) return null;
    return { app, ...(await deploymentHistory(ctx, { appId, cursor })) };
  },
});
