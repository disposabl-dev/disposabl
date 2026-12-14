import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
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
      const url = await ctx.runMutation(internal.connections.github.start, { userId });
      throw new ConvexError(`To create an app, connect your GitHub organization at ${url}`);
    }
    if (!connections.convex) throw new ConvexError("Connect your Convex team to create an app.");

    return ctx.runMutation(internal.apps.internal.create, {
      userId,
      name,
      platforms: [...new Set(["web" as const, ...platforms])],
      features: features && [...new Set(features)],
    });
  },
});
