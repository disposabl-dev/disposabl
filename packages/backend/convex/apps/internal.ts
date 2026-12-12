import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { normalizeOptions } from "../../../create-disposabl-app/options.mjs";
import { validatePageSize } from "../pagination";
import { ConvexError, v } from "convex/values";
import slugify from "slugify";
import { internalMutation, internalQuery } from "../../../disposabl-kit/server/functions";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import schema from "../schema";
import { findAppConnection, requiredConvexConnection, requiredGitHubConnection } from "./connections";

const user = { userId: v.id("users") };
const app = { ...user, appId: v.id("apps") };

export async function ownedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const row = await ctx.db.get("apps", appId);
  return row?.userId === userId ? row : null;
}

export const get = internalQuery({
  platforms: true,
  args: app,
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { userId, appId }) => ownedApp(ctx, userId, appId),
});

export const list = internalQuery({
  platforms: true,
  args: { ...user, paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("apps")),
  handler: (ctx, { userId, paginationOpts }) => {
    validatePageSize(paginationOpts.numItems);
    return ctx.db.query("apps").withIndex("by_userId", q => q.eq("userId", userId))
      .order("desc").paginate(paginationOpts);
  },
});

export const createFields = schema.doc("apps").pick("name", "platforms", "features").fields;

export const create = internalMutation({
  platforms: true,
  description: "Create an app and start provisioning its private GitHub repository and Convex project.",
  args: { ...user, ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, { userId, name: rawName, ...selection }) => {
    let options;
    try {
      options = normalizeOptions(selection);
    } catch (error) {
      throw new ConvexError(error instanceof Error ? error.message : "Invalid app configuration.");
    }
    const name = rawName.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const connection = await findAppConnection(ctx, userId);
    const { owner: githubOwner, installationId: githubInstallationId } = requiredGitHubConnection(connection);
    const { teamId: convexTeamId } = requiredConvexConnection(connection);
    const base = slugify(name, { lower: true, strict: true }) || "app";
    for (let suffix = 1; suffix <= 99; suffix++) {
      const ending = suffix === 1 ? "" : `-${suffix}`;
      const slug = base.slice(0, 64 - ending.length).replace(/-+$/, "") + ending;
      const exists = await ctx.db.query("apps").withIndex("by_slug", q => q.eq("slug", slug)).first();
      if (exists) continue;
      const appId = await ctx.db.insert("apps", {
        userId, slug, name, githubOwner, ...options,
        provisioning: { status: "pending", updatedAt: Date.now(), githubInstallationId, convexTeamId, providersStarted: false },
      });
      await ctx.scheduler.runAfter(0, internal.apps.actions.run.provision, { appId });
      return appId;
    }
    throw new ConvexError("Could not allocate a unique slug.");
  },
});

const leaseMs = 15 * 60_000;

export const retryProvisioning = internalMutation({
  platforms: true,
  args: app,
  returns: v.null(),
  handler: async (ctx, { userId, appId }) => {
    const row = await ownedApp(ctx, userId, appId);
    if (!row) throw new ConvexError("App not found.");
    const state = row.provisioning;
    if (state?.status === "ready") return null;
    if (state?.status === "deleting" || state?.status === "deleteFailed") {
      throw new ConvexError("App deletion has started.");
    }
    if (state && state.status !== "failed" && Date.now() - state.updatedAt < leaseMs) return null;
    if (!state && (row.githubRepositoryId || row.convexProjectId)) {
      throw new ConvexError("This app is already linked to provider resources.");
    }
    const connection = await findAppConnection(ctx, userId);
    const { owner: githubOwner, installationId: githubInstallationId } = requiredGitHubConnection(connection, row);
    const { teamId: convexTeamId } = requiredConvexConnection(connection, row);
    const providersStarted = state?.providersStarted ?? Boolean(
      row.githubRepositoryId || row.convexProjectId || state?.githubInstallationId || state?.convexTeamId,
    );
    await ctx.db.patch("apps", appId, {
      githubOwner,
      provisioning: { status: "pending", updatedAt: Date.now(), githubInstallationId, convexTeamId, providersStarted },
    });
    await ctx.scheduler.runAfter(0, internal.apps.actions.run.provision, { appId });
    return null;
  },
});

const deleteApp = internalMutation({
  platforms: { api: true, mcp: true },
  description: "Permanently delete the app, its managed repository and Convex project, previews, and deployments.",
  destructive: true,
  args: app,
  returns: v.null(),
  handler: async (ctx, { userId, appId }) => {
    const row = await ownedApp(ctx, userId, appId);
    if (!row) return null;
    const state = row.provisioning;
    const recent = state && Date.now() - state.updatedAt < leaseMs;
    if (recent && state.status === "deleting") return null;
    if (recent && state.status === "running") throw new ConvexError("App setup is running. Retry deletion shortly.");
    await ctx.db.patch("apps", appId, {
      provisioning: { ...state, status: "deleting", updatedAt: Date.now(), error: undefined },
    });
    await ctx.scheduler.runAfter(0, internal.apps.actions.run.remove, { appId });
    return null;
  },
});

export { deleteApp as delete };
