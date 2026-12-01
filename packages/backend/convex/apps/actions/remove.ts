"use node";

import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import { env, internalAction } from "../../_generated/server";
import { decryptConvexToken } from "../../connections/actions/crypto";
import { removeForUserArgs } from "../validators";
import { deleteProject } from "./convex";
import { deleteRepository, githubAppToken } from "./github";
import { ProviderError } from "./provider";

export const destroy = internalAction({
  args: removeForUserArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const plan = await ctx.runQuery(internal.apps.internal.prepareRemoval, args);
    if (!plan) return null;

    const { appId, githubOwner, githubRepoName, githubRepositoryId, githubInstallationId, convexProjectId, convexTeamId, convexAccessToken } = plan;
    try {
      const githubToken = githubAppToken(env.DISPOSABL_GITHUB_APP_ID, env.DISPOSABL_GITHUB_APP_PRIVATE_KEY);
      const convexToken = decryptConvexToken(convexAccessToken, args.userId, convexTeamId);
      await Promise.all([
        deleteRepository(githubToken, githubOwner, githubInstallationId, githubRepoName, githubRepositoryId),
        deleteProject(convexToken, convexProjectId, convexTeamId),
      ]);
      await ctx.runMutation(internal.apps.internal.finalizeRemoval, { userId: args.userId, appId });
      return null;
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      if (error instanceof ProviderError) throw new ConvexError(error.message);
      throw new ConvexError("App removal was interrupted. Retry to finish deleting the app.");
    }
  },
});
