import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { query } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { presentedDeployment, presentedPreview } from "../states";
import { getArgs, getPreview, getResult, proofUrlItem, resolvePreview } from "./internal";

export const get = query({ args: getArgs, returns: getResult, handler: async (ctx, args) => { const userId = await getAuthUserId(ctx); return userId ? getPreview(ctx, { ...args, userId }) : null; } });
export const list = query({
  args: { appId: v.id("apps") },
  returns: v.array(v.object({ preview: presentedPreview, deployments: v.array(presentedDeployment), proofUrls: v.array(proofUrlItem) })),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx), app = userId ? await getOwnedApp(ctx, userId, appId) : null;
    if (!app) return [];
    const previews = await ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId)).collect();
    const rows = await Promise.all(previews.map(async (preview) => {
      const [entry, proofs] = await Promise.all([
        resolvePreview(ctx, preview, app),
        Promise.all((preview.proofs ?? []).map(async (p) => {
          const [url, contentType] = await Promise.all([
            ctx.storage.getUrl(p.storageId),
            p.contentType !== undefined
              ? Promise.resolve(p.contentType)
              : ctx.db.system.get("_storage", p.storageId).then((m) => m?.contentType),
          ]);
          return url
            ? {
                storageId: p.storageId,
                url,
                ...(contentType ? { contentType } : {}),
                ...(p.label ? { label: p.label } : {}),
                ...(p.device ? { device: p.device } : {}),
                ...(p.stage ? { stage: p.stage } : {}),
              }
            : null;
        })),
      ]);
      return { ...entry, proofUrls: proofs.filter((x) => x !== null) };
    }));
    return rows.sort((a, b) => b.preview._creationTime - a.preview._creationTime);
  },
});
