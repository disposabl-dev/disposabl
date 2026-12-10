import { v } from "convex/values";
import { getOwnedApp } from "./apps";
import { requireUserId } from "./authSettings";
import { query } from "./_generated/server";
import schema from "./schema";

/** One deployment row (its app's owner only; null when missing or not theirs). */
export const get = query({
  args: { deploymentId: v.id("deployments") },
  returns: v.union(schema.doc("deployments"), v.null()),
  handler: async (ctx, args) => {
    await requireUserId(ctx);
    const deployment = await ctx.db.get("deployments", args.deploymentId);
    if (!deployment) return null;
    if (!(await getOwnedApp(ctx, deployment.appId))) return null;
    return deployment;
  },
});
