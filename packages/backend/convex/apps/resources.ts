"use node";

import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { createProject, verifyConvex } from "../lib/convex";
import { createRepository, verifyGitHub } from "../lib/github";
import { resources } from "./internal";

export const create = internalAction({
  args: { userId: v.id("users"), name: v.string() },
  returns: resources,
  handler: async (ctx, { userId, name }): Promise<typeof resources.type> => {
    const { github, convex } = await ctx.runQuery(internal.apps.internal.connections, { userId });
    const [githubToken, convexToken] = await Promise.all([
      verifyGitHub(github),
      verifyConvex(userId, convex),
    ]);
    const repo = await createRepository(githubToken, github.owner, name);
    try {
      const convexProjectId = await createProject(convexToken, convex.teamId, repo.githubRepoName);
      return { ...repo, convexProjectId };
    } catch (error) {
      const reason = error instanceof ConvexError ? error.data : "Could not confirm Convex project creation.";
      throw new ConvexError(
        `${reason} No app was saved. Check https://github.com/${repo.githubOwner}/${repo.githubRepoName} and your Convex team before retrying.`,
      );
    }
  },
});
