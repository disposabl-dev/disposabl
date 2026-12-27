import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { query } from "../_generated/server";
import { mutation } from "../functions";
import { ensure } from "../lib/core";
import {
  generateUploadUrls as createUploadUrls,
  deploymentView,
  type DeploymentView,
} from "./internal";

export const list = query({
  args: { appId: v.id("apps"), previewId: v.optional(v.id("previews")) },
  returns: v.array(deploymentView),
  handler: async (ctx, args): Promise<DeploymentView[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.deployments.internal.list, { userId, ...args }) : [];
  },
});

export const generateUploadUrls = mutation({
  args: {
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("macos")),
    includeBundle: v.optional(v.boolean()),
    includeSimulator: v.optional(v.boolean()),
  },
  returns: v.array(
    v.object({
      extension: v.string(),
      contentType: v.string(),
      disposition: v.string(),
      url: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const res = await createUploadUrls(ctx, args);
    ensure(res, "Repository not found.");
    return res;
  },
});
