import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { connect, type requireConnections } from "../connections/required";
import { createConvexProject } from "../lib/convex";
import { repositoryCreator } from "../lib/github";

export async function provision(
  ctx: ActionCtx,
  { github, convex, githubToken, convexToken }: Awaited<ReturnType<typeof requireConnections>>,
  { userId, name, platforms, features }: Pick<Doc<"apps">, "userId" | "name" | "platforms" | "features">,
): Promise<Id<"apps">> {
  const repos = await repositoryCreator(github, githubToken);
  if (!repos) return connect(ctx, userId, "github", github.installationId);
  const { reserve, saveRepository, create, release } = internal.apps.internal;
  const target = { userId, name, githubOwner: github.owner, teamId: convex.teamId };
  let from = 1;
  for (;;) {
    const { id, slug, next, repositoryId } = await ctx.runMutation(reserve, { ...target, from });
    try {
      if (repositoryId) {
        await repos.verifyRepository(slug, repositoryId);
      } else {
        const githubRepositoryId = await repos.createGithubRepo(slug);
        if (!githubRepositoryId) {
          await ctx.runMutation(release, { id });
          from = next;
          continue;
        }
        await ctx.runMutation(saveRepository, { id, githubRepositoryId });
      }
      const convexProjectId = await createConvexProject(convexToken, convex.teamId, slug);
      return await ctx.runMutation(create, { id, platforms, features, convexProjectId });
    } catch (error) {
      await ctx.runMutation(release, { id });
      throw error;
    }
  }
}
