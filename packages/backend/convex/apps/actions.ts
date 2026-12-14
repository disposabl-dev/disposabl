import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { requireConnections } from "../connections/required";
import { ensure } from "../lib/oauth";
import schema from "../schema";

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };

export const create = internalAction({
  platforms: true,
  description: "Create an app with a private GitHub repository and a Convex project, and return its ID.",
  args: { userId: v.id("users"), ...createFields },
  returns: v.id("apps"),
  handler: async (ctx, { userId, name, platforms = [], features }): Promise<Id<"apps">> => {
    name = name.trim();
    const length = [...name].length;
    ensure(
      length >= 3 && length <= 100 && /[\p{L}\p{N}]/u.test(name) && !/[\p{Cc}]/u.test(name),
      "Use a name of 3–100 characters containing a letter or number.",
    );

    const { github, teamId, createGithubRepo, createProject } = await requireConnections(ctx, userId);
    const { nextSlug, create: save } = internal.apps.internal;
    const target = { userId, name, github, teamId };
    let from = 1;
    for (;;) {
      const { slug, attempt } = await ctx.runQuery(nextSlug, { ...target, from });
      const githubRepositoryId = await createGithubRepo(slug);
      from = attempt + 1;
      if (!githubRepositoryId) continue;

      const created = `Created GitHub repository ${github.owner}/${slug}`;
      const convexProjectId = await createProject(slug).catch(() => {
        throw new ConvexError(`${created}. Check Convex for project ${slug} before retrying.`);
      });
      return ctx
        .runMutation(save, {
          target: { ...target, from: attempt },
          githubRepoName: slug,
          githubRepositoryId,
          convexProjectId,
          platforms: [...new Set(["web" as const, ...platforms])],
          features: features && [...new Set(features)],
        })
        .catch((error) => {
          const reason = error instanceof ConvexError ? error.data : "Couldn’t confirm the app was saved.";
          throw new ConvexError(
            `${reason} ${created} and Convex project ${slug} (ID ${convexProjectId}). Check both before retrying.`,
          );
        });
    }
  },
});
