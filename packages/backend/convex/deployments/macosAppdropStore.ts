import { v } from "convex/values";
import { internalMutation } from "../_generated/server";

export const finish = internalMutation({
  args: { appId: v.id("apps"), buildNumber: v.number(), bundleId: v.string(), url: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { appId, buildNumber, bundleId, url }) => {
    const app = await ctx.db.get("apps", appId);
    const macos = app?.prod?.macos;
    if (!app?.prod || !macos || macos.buildNumber !== buildNumber || macos.packageId !== bundleId) return false;
    await ctx.db.patch("apps", appId, { prod: { ...app.prod, macos: { ...macos, url } } });
    return true;
  },
});
