import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { query } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import schema from "../schema";
import { getArgs, getPreview, getResult, previewStatus } from "./internal";

const previewWithProofs = v.object({
  preview: schema.doc("previews"),
  deployments: v.array(schema.doc("deployments")),
  proofUrls: v.array(v.object({ storageId: v.id("_storage"), url: v.string() })),
});

export const get = query({
  args: getArgs,
  returns: getResult,
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    return userId ? getPreview(ctx, { ...args, userId }) : null;
  },
});

export const list = query({
  args: { appId: v.id("apps") },
  returns: v.array(previewWithProofs),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId || !(await getOwnedApp(ctx, userId, appId))) return [];
    const previews = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId))
      .collect();
    const resolved = await Promise.all(
      previews.map(async (preview) => {
        const deployments = await latestDeployments(ctx, preview.appId, preview._id);
        const status = previewStatus(
          preview,
          deployments.find((d) => d.platform === "web"),
        );
        const proofUrls = (
          await Promise.all(
            (preview.proofs ?? []).map(async (proof) => {
              const url = await ctx.storage.getUrl(proof.storageId);
              return url ? { storageId: proof.storageId, url } : null;
            }),
          )
        ).filter((item): item is { storageId: typeof item extends never ? never : NonNullable<typeof item>["storageId"]; url: string } => item !== null);
        return { preview: { ...preview, status }, deployments, proofUrls };
      }),
    );
    resolved.sort((a, b) => b.preview._creationTime - a.preview._creationTime);
    return resolved;
  },
});
