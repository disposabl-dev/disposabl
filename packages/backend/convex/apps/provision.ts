"use node";

import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { internalAction } from "../_generated/server";
import { convexToken } from "../connections";
import { requiredAppConnections } from "../connections/internal";
import {
  createConvexProject,
  createDeployKey,
  ensureProduction,
  getProject,
  verifyTeam,
} from "../lib/convex";
import {
  actionsSecrets,
  createGithubRepository,
  getRepository,
  installationFor,
  prepareSeed,
  signGitHubApp,
} from "../lib/github";
import { createAndroidKeystore, createOtaSigningKey } from "../lib/signing";
import { appResources } from "../schema";
import { createStarter } from "./starter";

const targets = v.object(appResources);

export const createResources = internalAction({
  args: { userId: v.id("users"), name: v.string() },
  returns: targets,
  handler: async (ctx, { userId, name }): Promise<typeof targets.type> => {
    const { github, convex } = await ctx.runQuery(internal.connections.internal.forCreation, { userId });
    const token = convexToken(userId, convex);
    const [installation] = await Promise.all([
      installationFor(signGitHubApp(), github),
      verifyTeam(token, convex.teamId),
    ]);
    const { slug, githubRepositoryId } = await createGithubRepository(installation, name);
    try {
      const convexProjectId = await createConvexProject(token, convex.teamId, slug);
      return {
        slug,
        githubRepositoryId,
        githubOwner: installation.owner,
        githubInstallationId: github.installationId,
        convexTeamId: convex.teamId,
        convexProjectId,
      };
    } catch (error) {
      const reason = error instanceof ConvexError ? error.data : "Could not confirm Convex project creation.";
      throw new ConvexError(
        `${reason} No app was saved. GitHub created https://github.com/${installation.owner}/${slug}`,
      );
    }
  },
});

async function setupSecrets(
  secrets: Awaited<ReturnType<typeof actionsSecrets>>,
  token: string,
  project: Awaited<ReturnType<typeof getProject>>,
) {
  const production = await ensureProduction(token, project.id);
  if (!(await secrets.has("CONVEX_DEPLOY_KEY"))) {
    await secrets.set("CONVEX_DEPLOY_KEY", await createDeployKey(token, project, production, "production"));
  }
  if (!(await secrets.has("CONVEX_DEPLOY_KEY_PREVIEW"))) {
    await secrets.set(
      "CONVEX_DEPLOY_KEY_PREVIEW",
      await createDeployKey(token, project, production, "preview"),
    );
  }
  if (!(await secrets.has("OTA_SIGNING_KEY_PEM"))) {
    await secrets.set("OTA_SIGNING_KEY_PEM", createOtaSigningKey());
  }
  // Prepare Android even for web-only apps. Write the password first so a
  // retry can safely regenerate an incomplete pair without replacing a key.
  if (!(await secrets.has("ANDROID_KEYSTORE_BASE64"))) {
    const { password, base64 } = createAndroidKeystore();
    await secrets.set("ONE_ANDROID_KEYSTORE_PASSWORD", password);
    await secrets.set("ANDROID_KEYSTORE_BASE64", base64);
  } else if (!(await secrets.has("ONE_ANDROID_KEYSTORE_PASSWORD"))) {
    throw new ConvexError("Restore ONE_ANDROID_KEYSTORE_PASSWORD for the existing Android keystore.");
  }
}

export const setup = internalAction({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const claimed = await ctx.runMutation(internal.apps.internal.claim, { appId });
    if (!claimed) return null;
    const { app, connection } = claimed;
    try {
      const { github, convex } = requiredAppConnections(connection, app);
      const jwt = signGitHubApp();
      const token = convexToken(app.userId, convex);
      const [installation, files] = await Promise.all([
        installationFor(jwt, github, app.githubRepositoryId),
        createStarter(app),
        verifyTeam(token, convex.teamId),
      ]);
      const repository = await getRepository(installation, app.slug, app.githubRepositoryId);
      const publish = await prepareSeed(jwt, repository, files);
      // A retry after a lost push response sees the existing app marker.
      if (publish) {
        const project = await getProject(token, convex.teamId, app.convexProjectId, app.slug);
        await setupSecrets(await actionsSecrets(jwt, repository), token, project);
        await publish();
      }
    } catch (error) {
      const message =
        error instanceof ConvexError && typeof error.data === "string"
          ? error.data
          : "App setup was interrupted. Retry to resume.";
      return ctx.runMutation(internal.apps.internal.finish, { appId, error: message });
    }
    return ctx.runMutation(internal.apps.internal.finish, { appId });
  },
});
