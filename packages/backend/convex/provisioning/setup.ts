"use node";

import { createDecipheriv, createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { env, internalAction } from "../_generated/server";
import { createDeployKey, ensureProduction, ensureProject } from "./convexProject";
import { ensureDeploySecrets, ensureRepository, seedRepository, signGitHubApp } from "./githubRepo";
import { starterFiles } from "./starter";

function convexCredential(connection: Doc<"connections"> | null, userId: string) {
  if (!connection?.convex) {
    const teamId = Number(env.DISPOSABL_CONVEX_TEAM_ID);
    const token = env.DISPOSABL_CONVEX_ACCESS_TOKEN;
    if (!token || !Number.isSafeInteger(teamId) || teamId < 1) {
      throw new ConvexError("Connect a Convex team or configure the default provisioning team.");
    }
    return { teamId, token };
  }
  const { teamId, sealedAccessToken } = connection.convex;
  try {
    const key = Buffer.from(env.CONNECTIONS_ENCRYPTION_KEY ?? "", "base64");
    const packed = Buffer.from(sealedAccessToken, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${userId}:convex:${teamId}`));
    decipher.setAuthTag(packed.subarray(-16));
    return { teamId, token: Buffer.concat([
      decipher.update(packed.subarray(12, -16)),
      decipher.final(),
    ]).toString("utf8") };
  } catch {
    throw new ConvexError("Reconnect Convex before retrying app setup.");
  }
}

export const run = internalAction({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const claimed = await ctx.runMutation(internal.provisioning.state.claim, { appId });
    if (!claimed) return null;
    const { app, connection } = claimed;
    let stage = "provider configuration";
    try {
      const github = connection?.github ?? {
        owner: env.DISPOSABL_GITHUB_OWNER,
        installationId: env.DISPOSABL_GITHUB_INSTALLATION_ID,
      };
      const appKey = env.DISPOSABL_GITHUB_APP_PRIVATE_KEY;
      const githubAppId = env.DISPOSABL_GITHUB_APP_ID;
      if (!github.owner || !github.installationId || !appKey || !githubAppId) {
        throw new ConvexError("Connect a GitHub organization or configure the default GitHub App installation.");
      }
      if (app.githubOwner && github.owner.toLowerCase() !== app.githubOwner.toLowerCase()) {
        throw new ConvexError("Reconnect the GitHub organization originally selected for this app.");
      }
      const convex = convexCredential(connection, app.userId);
      if (app.provisioning?.convexTeamId && convex.teamId !== app.provisioning.convexTeamId) {
        throw new ConvexError("Reconnect the Convex team originally selected for this app.");
      }
      const identifier = createHash("sha256").update(appId).digest("hex").slice(0, 12);
      const name = app.slug.slice(0, 48).replace(/-+$/, "") + "-" + identifier;
      const jwt = signGitHubApp(githubAppId, appKey);

      stage = "GitHub repository";
      const repository = await ensureRepository(jwt, {
        owner: github.owner,
        installationId: github.installationId,
      }, name, app.githubRepositoryId);
      await ctx.runMutation(internal.provisioning.state.checkpoint, {
        appId,
        githubOwner: repository.repo.owner.login,
        githubRepoName: repository.repo.name,
        githubRepositoryId: repository.repo.id,
        convexTeamId: convex.teamId,
      });

      const starterPromise = starterFiles(
        app.name, repository.repo.default_branch, app.slug, env.CONVEX_SITE_URL,
      );
      starterPromise.catch(() => {});

      stage = "Convex project";
      const project = await ensureProject(convex.token, convex.teamId, name, app.convexProjectId);
      await ctx.runMutation(internal.provisioning.state.checkpoint, { appId, convexProjectId: project.id });
      const production = await ensureProduction(convex.token, project.id);

      stage = "GitHub Actions secrets";
      await ensureDeploySecrets(jwt, repository, [
        { name: "CONVEX_DEPLOY_KEY", create: () => createDeployKey(convex.token, project, production, "production") },
        { name: "CONVEX_DEPLOY_KEY_PREVIEW", create: () => createDeployKey(convex.token, project, production, "preview") },
      ]);

      stage = "GitHub starter commit";
      await seedRepository(jwt, repository, () => starterPromise);
      await ctx.runMutation(internal.provisioning.state.finish, { appId });
    } catch (error) {
      console.error("Provisioning setup failed", stage, error);
      const message = error instanceof ConvexError && typeof error.data === "string"
        ? error.data
        : "App setup was interrupted. Retry to resume.";
      await ctx.runMutation(internal.provisioning.state.finish, { appId, error: `${stage}: ${message}` });
    }
    return null;
  },
});
