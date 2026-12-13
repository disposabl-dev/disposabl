import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema, { appResources, platform } from "../schema";
import { findAppConnection } from "../connections/internal";

export const get = internalQuery({
  platforms: true,
  description: "Read your app and its provisioning status.",
  // HTTP and MCP supply untrusted text. Normalize here so a malformed ID
  // yields a client error instead of a failed internal function invocation.
  args: { userId: v.id("users"), appId: v.string() },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, { userId, appId }) => {
    const id = ctx.db.normalizeId("apps", appId);
    if (!id) throw new ConvexError("Invalid app ID.");
    const app = await ctx.db.get("apps", id);
    return app?.userId === userId ? app : null;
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
