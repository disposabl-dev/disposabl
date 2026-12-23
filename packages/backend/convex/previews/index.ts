import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { query } from "../_generated/server";
import { getAppReadAccess } from "../apps/internal";
import { presentedDeployment, presentedPreview } from "../states";
import { getArgs, getPreview, getResult, proofUrlItem, resolvePreview, resolveProofUrls } from "./internal";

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
  returns: v.array(v.object({ preview: presentedPreview, deployments: v.array(presentedDeployment), proofUrls: v.array(proofUrlItem) })),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    const access = userId ? await getAppReadAccess(ctx, userId, appId) : null;
    if (!access) return [];
    const app = access.app;
    const [pending, published, archived] = await Promise.all([
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "pending")).order("desc").take(25),
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "published")).order("desc").take(25),
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "archived")).order("desc").take(10),
    ]);
    const previews = [...pending, ...published, ...archived].sort((a, b) => b._creationTime - a._creationTime);
    return Promise.all(
      previews.map(async (preview) => {
        const [entry, proofUrls] = await Promise.all([
          resolvePreview(ctx, preview, app),
          preview.state.kind === "archived" ? Promise.resolve([]) : resolveProofUrls(ctx, preview.proofs),
        ]);
        return { ...entry, proofUrls };
      }),
    );
  },
});
