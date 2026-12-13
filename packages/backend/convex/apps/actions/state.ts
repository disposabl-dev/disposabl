import { v } from "convex/values";
import { internalMutation } from "../../_generated/server";
import schema from "../../schema";
import { findAppConnection } from "../connections";

const appId = v.id("apps");

export const claim = internalMutation({
  args: { appId },
  returns: v.union(
    v.null(),
    v.object({
      app: schema.doc("apps"),
      connection: v.union(schema.doc("connections"), v.null()),
    }),
  ),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning.status !== "pending") return null;
    await ctx.db.patch("apps", appId, { provisioning: { status: "running", updatedAt: Date.now() } });
    return { app, connection: await findAppConnection(ctx, app.userId) };
  },
});

export const checkpoint = internalMutation({
  args: {
    appId,
    progress: v.union(
      v.object({ githubRepoName: v.string(), githubRepositoryId: v.number() }),
      v.object({ convexProjectId: v.number() }),
      v.object({ status: v.literal("failed"), error: v.string() }),
      v.object({ status: v.literal("ready") }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { appId, progress }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning.status !== "running") throw new Error("App setup is not running.");
    const updatedAt = Date.now();
    if ("status" in progress) {
      await ctx.db.patch("apps", appId, { provisioning: { ...progress, updatedAt } });
    } else {
      await ctx.db.patch("apps", appId, { ...progress, provisioning: { status: "running", updatedAt } });
    }
    return null;
  },
});
