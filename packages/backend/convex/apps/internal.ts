import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import schema, { appResources, platform } from "../schema";
import { findAppConnection, requiredAppConnections } from "../connections/internal";

async function ownedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

export const get = internalQuery({
  platforms: true,
  description: "Read your app and its provisioning status.",
  // HTTP and MCP supply untrusted text. Normalize here so a malformed ID
  // yields a client error instead of a failed internal function invocation.
  args: { userId: v.id("users"), appId: v.string() },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { userId, appId }) => {
    const id = ctx.db.normalizeId("apps", appId);
    if (!id) throw new ConvexError("Invalid app ID.");
    return ownedApp(ctx, userId, id);
  },
});

export const save = internalMutation({
  args: { userId: v.id("users"), name: v.string(), platforms: v.array(platform), ...appResources },
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const appId = await ctx.db.insert("apps", {
      ...args,
      provisioning: { status: "pending", updatedAt: Date.now() },
    });
    await ctx.scheduler.runAfter(0, internal.apps.provision.setup, { appId });
    return appId;
  },
});

export const retryProvisioning = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { userId, appId }) => {
    const app = await ownedApp(ctx, userId, appId);
    if (!app) throw new ConvexError("App not found.");
    const { status, updatedAt } = app.provisioning;
    // A Node action has a ten-minute runtime limit. Allow recovery after a hard timeout.
    if (status === "ready" || (status !== "failed" && Date.now() - updatedAt < 15 * 60_000)) return null;
    requiredAppConnections(await findAppConnection(ctx, userId), app);
    await ctx.db.patch("apps", appId, { provisioning: { status: "pending", updatedAt: Date.now() } });
    await ctx.scheduler.runAfter(0, internal.apps.provision.setup, { appId });
    return null;
  },
});

export const claim = internalMutation({
  args: { appId: v.id("apps") },
  returns: v.union(
    v.null(),
    v.object({ app: schema.doc("apps"), connection: v.union(schema.doc("connections"), v.null()) }),
  ),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning.status !== "pending") return null;
    await ctx.db.patch("apps", appId, { provisioning: { status: "running", updatedAt: Date.now() } });
    return { app, connection: await findAppConnection(ctx, app.userId) };
  },
});

export const finish = internalMutation({
  args: { appId: v.id("apps"), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { appId, error }) => {
    await ctx.db.patch("apps", appId, {
      provisioning: { status: error ? "failed" : "ready", updatedAt: Date.now(), error },
    });
    return null;
  },
});
