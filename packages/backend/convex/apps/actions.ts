import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { convexConnectionUrl } from "../lib/convex";
import { githubConnectionUrl } from "../lib/github";
import schema from "../schema";

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };

export const create = internalAction({
  platforms: true,
  description: "Create an app and return its ID.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const name = args.name.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const { userId, platforms = [], features } = args;
    const connections = await ctx.runQuery(internal.connections.internal.get, { userId });
    if (!connections?.github) {
      const state = await ctx.runMutation(internal.connections.flows.start, { userId, provider: "github" });
      throw new ConvexError(
        `To create an app, connect your GitHub organization at ${githubConnectionUrl(state)}`,
      );
    }
    if (!connections.convex) {
      const state = await ctx.runMutation(internal.connections.flows.start, { userId, provider: "convex" });
      throw new ConvexError(`To create an app, connect your Convex team at ${convexConnectionUrl(state)}`);
    }

    return ctx.runMutation(internal.apps.internal.create, {
      userId,
      name,
      platforms: [...new Set(["web" as const, ...platforms])],
      features: features && [...new Set(features)],
    });
  },
});
