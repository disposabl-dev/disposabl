import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { query } from "../../_generated/server";
import { mutation } from "../../functions";
import { ensure } from "../../lib/core";
import { generateV2UploadUrls, v2DeploymentView, type V2DeploymentView } from "./internal";

export const list = query({
  args: { appId: v.id("v2Apps"), previewId: v.optional(v.id("v2Previews")) },
  returns: v.array(v2DeploymentView),
  handler: async (ctx, args): Promise<V2DeploymentView[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.v2.deployments.internal.list, { userId, ...args }) : [];
  },
});

export const generateUploadUrls = mutation({
  args: {
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("macos")),
    includeBundle: v.optional(v.boolean()),
    includeSimulator: v.optional(v.boolean()),
  },
  returns: v.array(v.object({ extension: v.string(), contentType: v.string(), disposition: v.string(), url: v.string() })),
  handler: async (ctx, args) => {
    const res = await generateV2UploadUrls(ctx, args);
    ensure(res, "Repository not found.");
    return res;
  },
});
