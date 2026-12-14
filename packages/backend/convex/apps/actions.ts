import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { requireConnections } from "../connections/required";
import { createConvexProject } from "../lib/convex";
import schema from "../schema";

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };

export const create = internalAction({
  platforms: true,
  description: "Create an app with a private GitHub repository and a Convex project, and return its ID.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, args): Promise<Id<"apps">> => {
    const name = args.name.trim();
    const length = [...name].length;
    if (length < 3 || length > 100 || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}]/u.test(name)) {
      throw new ConvexError("Use a name of 3–100 characters containing a letter or number.");
    }
    const { userId, platforms = [], features } = args;
    const { github, createGithubRepo, convexToken, teamId } = await requireConnections(ctx, userId);
    const { nextSlug, create: saveApp } = internal.apps.internal;
    const target = { userId, name, github, teamId };
    let from = 1;
    for (;;) {
      const { slug, attempt } = await ctx.runQuery(nextSlug, { ...target, from });
      const githubRepositoryId = await createGithubRepo(slug);
      if (!githubRepositoryId) {
        from = attempt + 1;
        continue;
      }
      const repository = `${github.owner}/${slug}`;
      const convexProjectId = await createConvexProject(convexToken, teamId, slug).catch(() => {
        throw new ConvexError(
          `Created GitHub repository ${repository}. Check Convex for project ${slug} before retrying.`,
        );
      });
      try {
        return await ctx.runMutation(saveApp, {
          target: { ...target, from: attempt },
          githubRepoName: slug,
          githubRepositoryId,
          convexProjectId,
          platforms: [...new Set(["web" as const, ...platforms])],
          features: features && [...new Set(features)],
        });
      } catch (error) {
        const reason = error instanceof ConvexError ? error.data : "Couldn’t confirm the app was saved.";
        throw new ConvexError(
          `${reason} Created GitHub repository ${repository} and Convex project ${slug} (ID ${convexProjectId}). Check both before retrying.`,
        );
      }
    }
  },
});
