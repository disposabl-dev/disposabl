import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { createFields, ownedApp, targets } from "./apps/internal";
import { forUser } from "./connections/flows";
import schema from "./schema";

const app = { appId: v.id("apps") };

export const create = mutation({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> =>
    ctx.runMutation(internal.apps.internal.create, { ...args, userId: await requireUserId(ctx) }),
});

export const get = query({
  args: app,
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, { appId }): Promise<Doc<"apps"> | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ownedApp(ctx, userId, appId) : null;
  },
});

export const retryProvisioning = mutation({
  args: app,
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    const userId = await requireUserId(ctx);
    const app = await ownedApp(ctx, userId, appId);
    if (!app) throw new ConvexError("App not found.");
    const { status, updatedAt } = app.provisioning;
    // A Node action has a ten-minute runtime limit. Allow recovery after a hard timeout.
    if (status === "ready" || (status !== "failed" && Date.now() - updatedAt < 15 * 60_000)) return null;
    targets(await forUser(ctx, userId), app);
    await ctx.db.patch("apps", appId, { provisioning: { status: "pending", updatedAt: Date.now() } });
    await ctx.scheduler.runAfter(0, internal.apps.provision.run, { appId });
    return null;
  },
});
