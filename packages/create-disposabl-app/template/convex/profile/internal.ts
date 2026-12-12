import { v } from "convex/values";
import { components } from "../_generated/api";
import { internalQuery } from "../../lib/server/functions";

export const me = internalQuery({
  platforms: true,
  description: "Read your username.",
  args: { userId: v.id("users") },
  returns: v.union(v.string(), v.null()),
  handler: (ctx, { userId }) => ctx.runQuery(components.authUsername.public.getUsername, { userId }),
});
