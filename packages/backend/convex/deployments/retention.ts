import { v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation } from "../functions";
import { deploymentMachine } from "../machines";

export const MAX_RETAINED_NATIVE_BUILDS = 5;
export const NATIVE_BUILD_PLATFORMS = ["ios", "android", "macos"] as const;

const DEPLOYMENTS_PAGE_SIZE = 50;
const APPS_PAGE_SIZE = 25;
const PREVIEWS_PAGE_SIZE = 50;

const nativePlatformValidator = v.union(v.literal("ios"), v.literal("android"), v.literal("macos"));

export const pruneForTarget = internalMutation({
  args: {
    appId: v.id("apps"),
    previewId: v.optional(v.id("previews")),
    platform: nativePlatformValidator,
    cursor: v.optional(v.union(v.string(), v.null())),
    retainedCount: v.optional(v.number()),
  },
  returns: v.object({ kept: v.number(), pruned: v.number(), more: v.boolean() }),
  handler: async (ctx, { appId, previewId, platform, cursor, retainedCount }) => {
    const page = await ctx.db
      .query("deployments")
      .withIndex("by_target_and_status", (q) =>
        q
          .eq("appId", appId)
          .eq("previewId", previewId)
          .eq("platform", platform)
          .eq("type", "native")
          .eq("state.kind", "success"),
      )
      .order("desc")
      .paginate({ numItems: DEPLOYMENTS_PAGE_SIZE, cursor: cursor ?? null });

    let kept = retainedCount ?? 0;
    let pruned = 0;

    for (const row of page.page) {
      if (row.state.kind !== "success" || !row.state.artifacts?.length) continue;
      if (kept < MAX_RETAINED_NATIVE_BUILDS) {
        kept += 1;
        continue;
      }
      const res = await deploymentMachine.trySend(ctx, row._id, { type: "PRUNE_ARTIFACTS" });
      if (res.status === "done") pruned += 1;
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.deployments.retention.pruneForTarget, {
        appId,
        ...(previewId !== undefined ? { previewId } : {}),
        platform,
        cursor: page.continueCursor,
        retainedCount: kept,
      });
    }

    return { kept, pruned, more: !page.isDone };
  },
});

export const prunePreviewsForApp = internalMutation({
  args: {
    appId: v.id("apps"),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ scheduledTargets: v.number(), more: v.boolean() }),
  handler: async (ctx, { appId, cursor }) => {
    const page = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_slug", (q) => q.eq("appId", appId))
      .paginate({ numItems: PREVIEWS_PAGE_SIZE, cursor: cursor ?? null });

    let scheduledTargets = 0;
    for (const preview of page.page) {
      for (const platform of NATIVE_BUILD_PLATFORMS) {
        const hasNativeSuccess = await ctx.db
          .query("deployments")
          .withIndex("by_target_and_status", (q) =>
            q
              .eq("appId", appId)
              .eq("previewId", preview._id)
              .eq("platform", platform)
              .eq("type", "native")
              .eq("state.kind", "success"),
          )
          .first();
        if (hasNativeSuccess) {
          await ctx.scheduler.runAfter(0, internal.deployments.retention.pruneForTarget, {
            appId,
            previewId: preview._id,
            platform,
          });
          scheduledTargets += 1;
        }
      }
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.deployments.retention.prunePreviewsForApp, {
        appId,
        cursor: page.continueCursor,
      });
    }

    return { scheduledTargets, more: !page.isDone };
  },
});

export const pruneAll = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({ scannedApps: v.number(), scheduledTargets: v.number(), more: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query("apps")
      .paginate({ numItems: APPS_PAGE_SIZE, cursor: cursor ?? null });

    let scheduledTargets = 0;
    for (const app of page.page) {
      if (app.state.kind === "deleting") continue;
      for (const platform of NATIVE_BUILD_PLATFORMS) {
        const hasNativeSuccess = await ctx.db
          .query("deployments")
          .withIndex("by_target_and_status", (q) =>
            q
              .eq("appId", app._id)
              .eq("previewId", undefined)
              .eq("platform", platform)
              .eq("type", "native")
              .eq("state.kind", "success"),
          )
          .first();
        if (hasNativeSuccess) {
          await ctx.scheduler.runAfter(0, internal.deployments.retention.pruneForTarget, {
            appId: app._id,
            platform,
          });
          scheduledTargets += 1;
        }
      }

      const hasPreview = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id))
        .first();
      if (hasPreview) {
        await ctx.scheduler.runAfter(0, internal.deployments.retention.prunePreviewsForApp, {
          appId: app._id,
        });
      }
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.deployments.retention.pruneAll, {
        cursor: page.continueCursor,
      });
    }

    return { scannedApps: page.page.length, scheduledTargets, more: !page.isDone };
  },
});
