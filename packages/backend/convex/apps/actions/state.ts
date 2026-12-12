import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { internalMutation, internalQuery, type QueryCtx } from "../../_generated/server";
import schema from "../../schema";
import { findAppConnection } from "../connections";

const args = { appId: v.id("apps") };
const plan = v.union(v.null(), v.object({
  app: schema.doc("apps"),
  connection: v.union(schema.doc("connections"), v.null()),
}));

async function load(ctx: QueryCtx, { appId }: { appId: typeof args.appId.type }, status: "pending" | "deleting") {
  const app = await ctx.db.get("apps", appId);
  if (app?.provisioning?.status !== status) return null;
  const connection = await findAppConnection(ctx, app.userId);
  return { app, connection };
}

export const claim = internalMutation({
  args,
  returns: plan,
  handler: async (ctx, input) => {
    const state = await load(ctx, input, "pending");
    if (!state) return null;
    await ctx.db.patch("apps", input.appId, {
      provisioning: { ...state.app.provisioning, status: "running", updatedAt: Date.now() },
    });
    return state;
  },
});

export const deletion = internalQuery({
  args,
  returns: plan,
  handler: (ctx, input) => load(ctx, input, "deleting"),
});

export const checkpoint = internalMutation({
  args: {
    ...args,
    githubOwner: v.optional(v.string()),
    githubInstallationId: v.optional(v.string()),
    githubRepoName: v.optional(v.string()),
    githubRepositoryId: v.optional(v.number()),
    convexProjectId: v.optional(v.number()),
    convexTeamId: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { appId, githubInstallationId, convexTeamId, ...fields }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning?.status !== "running") throw new Error("App setup is not running");
    await ctx.db.patch("apps", appId, {
      ...fields,
      provisioning: {
        ...app.provisioning,
        updatedAt: Date.now(),
        providersStarted: true,
        githubInstallationId: githubInstallationId ?? app.provisioning.githubInstallationId,
        convexTeamId: convexTeamId ?? app.provisioning.convexTeamId,
      },
    });
    return null;
  },
});

export const finish = internalMutation({
  args: { ...args, deleting: v.optional(v.boolean()), error: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { appId, deleting, error }) => {
    const app = await ctx.db.get("apps", appId);
    const state = app?.provisioning;
    if (state?.status !== (deleting ? "deleting" : "running")) return null;
    await ctx.db.patch("apps", appId, {
      provisioning: { ...state, status: deleting ? "deleteFailed" : error ? "failed" : "ready", updatedAt: Date.now(), error },
    });
    return null;
  },
});

export const purge = internalMutation({
  args,
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (app?.provisioning?.status !== "deleting") return null;
    const deployments = await ctx.db.query("deployments")
      .withIndex("by_appId_and_environment_and_platform", q => q.eq("appId", appId)).take(100);
    const previews = deployments.length === 100 ? [] : await ctx.db.query("previews")
      .withIndex("by_appId_and_previewSlug", q => q.eq("appId", appId)).take(100);
    for (const deployment of deployments) await ctx.db.delete("deployments", deployment._id);
    for (const preview of previews) await ctx.db.delete("previews", preview._id);
    if (deployments.length === 100 || previews.length === 100) {
      await ctx.scheduler.runAfter(0, internal.apps.actions.state.purge, { appId });
    } else {
      await ctx.db.delete("apps", appId);
    }
    return null;
  },
});
