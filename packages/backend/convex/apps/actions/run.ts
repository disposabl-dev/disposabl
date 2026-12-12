"use node";

import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { env, internalAction } from "../../_generated/server";
import { requiredGitHubConnection } from "../connections";
import { createDeployKey, deleteProject, ensureProduction, ensureProject, verifyTeam } from "./convexProject";
import { deleteRepository, ensureDeploySecrets, ensureRepository, installationFor, seedRepository, signGitHubApp } from "./githubRepo";
import { convexCredential } from "../../connections/verify";
import { createStarter } from "create-disposabl-app/starter.mjs";

const state = internal.apps.actions.state;

function githubCredential(app: Doc<"apps">, connection: Doc<"connections"> | null) {
  const target = requiredGitHubConnection(connection, app);
  return { jwt: signGitHubApp(), target };
}

function resourceName(app: Doc<"apps">) {
  const suffix = createHash("sha256").update(app._id).digest("hex").slice(0, 12);
  return app.slug.slice(0, 48).replace(/-+$/, "") + "-" + suffix;
}

async function both<A, B>(first: Promise<A>, second: Promise<B>) {
  const [a, b] = await Promise.allSettled([first, second]);
  if (a.status === "rejected") throw a.reason;
  if (b.status === "rejected") throw b.reason;
  return [a.value, b.value] as const;
}

const args = { appId: v.id("apps") };

export const provision = internalAction({
  args,
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const claimed = await ctx.runMutation(state.claim, { appId });
    if (!claimed) return null;
    const { app, connection } = claimed;
    try {
      const { jwt, target } = githubCredential(app, connection);
      const { token, teamId } = convexCredential(app, connection);
      const [installation] = await both(installationFor(jwt, target), verifyTeam(token, teamId));
      const name = resourceName(app);
      await ctx.runMutation(state.checkpoint, {
        appId, githubOwner: target.owner, githubInstallationId: target.installationId, convexTeamId: teamId,
      });
      const [repository, { project, production }] = await both(
        (async () => {
          const repository = await ensureRepository(installation, name, app.githubRepositoryId);
          await ctx.runMutation(state.checkpoint, {
            appId, githubRepoName: repository.repo.name, githubRepositoryId: repository.repo.id,
          });
          return repository;
        })(),
        (async () => {
          const project = await ensureProject(token, teamId, name, app.convexProjectId);
          await ctx.runMutation(state.checkpoint, { appId, convexProjectId: project.id });
          return { project, production: await ensureProduction(token, project.id) };
        })(),
      );
      await ensureDeploySecrets(jwt, repository, [
        { name: "CONVEX_DEPLOY_KEY", create: () => createDeployKey(token, project, production, "production") },
        { name: "CONVEX_DEPLOY_KEY_PREVIEW", create: () => createDeployKey(token, project, production, "preview") },
      ]);
      await seedRepository(jwt, repository, () => createStarter(app, env.CONVEX_SITE_URL));
      await ctx.runMutation(state.finish, { appId });
    } catch (error) {
      await ctx.runMutation(state.finish, { appId, error: failure(error, appId) });
    }
    return null;
  },
});

export const remove = internalAction({
  args,
  returns: v.null(),
  handler: async (ctx, { appId }): Promise<null> => {
    const plan = await ctx.runQuery(state.deletion, { appId });
    if (!plan) return null;
    const { app, connection } = plan;
    if (app.provisioning?.providersStarted === false && !app.githubRepositoryId && !app.convexProjectId) {
      return ctx.runMutation(state.purge, { appId });
    }
    const name = resourceName(app);
    try {
      await both(
        (async () => {
          if (app.githubRepositoryId ? app.githubRepoName !== name : !app.provisioning?.githubInstallationId) return;
          const { jwt, target } = githubCredential(app, connection);
          await deleteRepository(jwt, target, name, app.githubRepositoryId);
        })(),
        (async () => {
          if (!app.convexProjectId && !app.provisioning?.convexTeamId) return;
          const { token, teamId } = convexCredential(app, connection);
          await deleteProject(token, teamId, name, app.convexProjectId);
        })(),
      );
      await ctx.runMutation(state.purge, { appId });
    } catch (error) {
      await ctx.runMutation(state.finish, { appId, deleting: true, error: failure(error, appId) });
    }
    return null;
  },
});

function failure(error: unknown, appId: Id<"apps">) {
  if (error instanceof ConvexError && typeof error.data === "string") return error.data;
  console.error("App operation failed", appId, error);
  return "App operation interrupted. Retry to resume.";
}
