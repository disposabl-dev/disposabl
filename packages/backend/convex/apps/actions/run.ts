"use node";

import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import { internalAction } from "../../_generated/server";
import { convexToken } from "../../connections";
import { requiredAppConnections } from "../connections";
import { createDeployKey, ensureProduction, ensureProject, verifyTeam } from "./convexProject";
import {
  ensureDeploySecrets,
  ensureRepository,
  installationFor,
  prepareSeed,
  signGitHubApp,
} from "./githubRepo";
import { createStarter } from "./starter";

const state = internal.apps.actions.state;

export const provision = internalAction({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const claimed = await ctx.runMutation(state.claim, { appId });
    if (!claimed) return null;
    const { app, connection } = claimed;
    try {
      const { github, convex } = requiredAppConnections(connection, app);
      const jwt = signGitHubApp();
      const token = convexToken(app.userId, convex);
      // Derive independent recovery markers so knowing the resource name alone
      // cannot make an unrelated repository or project eligible for adoption.
      const marker = (label: string) =>
        createHash("sha256").update(`${label}:${appId}`).digest("hex").slice(0, 16);
      const suffix = marker("name").slice(0, 12);
      const tag = `disposabl-${marker("convex")}`;
      const name = app.slug.slice(0, 48).replace(/-+$/, "") + "-" + suffix;
      const [installation, files] = await Promise.all([
        installationFor(jwt, github),
        createStarter(app, suffix),
        verifyTeam(token, convex.teamId),
      ]);

      const repository = await ensureRepository(installation, name, marker("github"), app.githubRepositoryId);
      await ctx.runMutation(state.checkpoint, {
        appId,
        progress: { githubRepoName: repository.repo.name, githubRepositoryId: repository.repo.id },
      });
      const publish = await prepareSeed(jwt, repository, files);
      if (!publish) {
        // A previous attempt already advanced main after installing both keys.
        if (!app.githubRepositoryId || !app.convexProjectId)
          throw new ConvexError("Unexpected starter repository.");
        return ctx.runMutation(state.checkpoint, { appId, progress: { status: "ready" } });
      }
      const project = await ensureProject(token, convex.teamId, name, tag, app.convexProjectId);
      await ctx.runMutation(state.checkpoint, { appId, progress: { convexProjectId: project.id } });
      const production = await ensureProduction(token, project.id);

      await ensureDeploySecrets(jwt, repository, [
        {
          name: "CONVEX_DEPLOY_KEY",
          create: () => createDeployKey(token, project, production, "production"),
        },
        {
          name: "CONVEX_DEPLOY_KEY_PREVIEW",
          create: () => createDeployKey(token, project, production, "preview"),
        },
      ]);
      // Advancing main triggers the first deployment. Both secrets must already exist.
      await publish();
      await ctx.runMutation(state.checkpoint, { appId, progress: { status: "ready" } });
    } catch (error) {
      // Never put provider response bodies, tokens or arbitrary errors on an app.
      const message =
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "App setup was interrupted. Retry to resume.";
      await ctx.runMutation(state.checkpoint, { appId, progress: { status: "failed", error: message } });
    }
    return null;
  },
});
