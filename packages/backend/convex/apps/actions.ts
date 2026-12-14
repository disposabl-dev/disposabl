import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };

export const create = internalAction({
  platforms: true,
  description:
    "Create an app with a private GitHub repository and a Convex project in your connected accounts.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const name = args.name.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const { userId, platforms = [], features } = args;
    const resources = await ctx.runAction(internal.apps.resources.create, { userId, name });
    try {
      return await ctx.runMutation(internal.apps.internal.save, {
        userId,
        name,
        platforms: [...new Set(["web" as const, ...platforms])],
        features: features && [...new Set(features)],
        ...resources,
      });
    } catch {
      const { githubOwner, githubRepoName, convexProjectId } = resources;
      throw new ConvexError(
        `Could not confirm the app was saved. Check https://github.com/${githubOwner}/${githubRepoName} and Convex project ${convexProjectId} before retrying.`,
      );
    }
  },
});
