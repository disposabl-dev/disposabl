import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import schema from "../schema";

export const claim = internalMutation({
  args: { appId: v.id("apps") },
  returns: v.union(v.null(), v.object({
    app: schema.doc("apps"),
    connection: v.union(schema.doc("connections"), v.null()),
  })),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning?.status !== "pending") return null;
    const connection = await ctx.db.query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", app.userId))
      .unique();
    await ctx.db.patch("apps", appId, {
      provisioning: { ...app.provisioning, status: "running", updatedAt: Date.now() },
    });
    return { app, connection };
  },
});

export const checkpoint = internalMutation({
  args: {
    appId: v.id("apps"),
    githubOwner: v.optional(v.string()),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    convexTeamId: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { appId, convexTeamId, ...fields }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning?.status !== "running") throw new Error("App setup is not running");
    if (fields.githubRepositoryId !== undefined) {
      const linked = await ctx.db.query("apps")
        .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", fields.githubRepositoryId))
        .unique();
      if (linked && linked._id !== appId) throw new Error("Repository is already linked to another app");
      if (app.githubRepositoryId && app.githubRepositoryId !== fields.githubRepositoryId) {
        throw new Error("App is already linked to a different repository");
      }
    }
    if (fields.convexProjectId !== undefined && app.convexProjectId && fields.convexProjectId !== app.convexProjectId) {
      throw new Error("App is already linked to a different project");
    }
    if (convexTeamId !== undefined && app.provisioning.convexTeamId && app.provisioning.convexTeamId !== convexTeamId) {
      throw new Error("App is already linked to a different team");
    }
    await ctx.db.patch("apps", appId, {
      ...fields,
      provisioning: {
        ...app.provisioning,
        updatedAt: Date.now(),
        convexTeamId: convexTeamId ?? app.provisioning.convexTeamId,
      },
    });
    return null;
  },
});

export const finish = internalMutation({
  args: { appId: v.id("apps"), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { appId, error }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning?.status !== "running") return null;
    await ctx.db.patch("apps", appId, {
      provisioning: {
        ...app.provisioning,
        status: error ? "failed" : "ready",
        updatedAt: Date.now(),
        error,
      },
    });
    return null;
  },
});
