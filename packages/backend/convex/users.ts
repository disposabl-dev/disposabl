import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";

export const me = internalQuery({
  platforms: true,
  description: "Read your user ID, account label and username if set.",
  args: { userId: v.id("users") },
  returns: v.object({ userId: v.id("users"), label: v.string(), username: v.union(v.string(), v.null()) }),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable");
    const username = user.provider
      ? null
      : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    // Connected apps get a stable ID and a label without the account's email.
    return { userId, username, label: username ?? providerLabel(user.provider) };
  },
});
