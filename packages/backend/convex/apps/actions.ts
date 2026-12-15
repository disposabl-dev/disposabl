import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { requireConnections } from "../connections/required";
import { hashState } from "../connections/flows";
import { ensure } from "../lib/errors";
import schema from "../schema";

function newFeedbackKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return "dsp_feedback_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const { name, platforms, features } = schema.doc("apps").fields;
export const createFields = { name, platforms: v.optional(platforms), features };
export const deleteFields = { appId: v.id("apps") };
export const deleteResult = v.object({
  appId: v.id("apps"),
  deletedGithubRepo: v.boolean(),
  deletedConvexProject: v.boolean(),
  deletedPreviews: v.number(),
  deletedDeployments: v.number(),
  deletedFiles: v.number(),
});

const args = { userId: v.id("users"), ...createFields };

export const create = internalAction({
  platforms: true,
  description: "Create new apps.",
  args,
  returns: v.id("apps"),
  handler: createApp,
});

export async function createApp(ctx: ActionCtx, input: ObjectType<typeof args>): Promise<Id<"apps">> {
  const { userId, platforms = [], features } = input;
  const name = input.name.trim();
  const length = [...name].length;
  ensure(
    length >= 3 && length <= 100 && /[\p{L}\p{N}]/u.test(name) && !/[\p{Cc}]/u.test(name),
    "Use a name of 3–100 characters containing a letter or number.",
  );

  const { github, teamId, createRepo, getRepoPublicKey, putRepoSecret, createConvexProject } =
    await requireConnections(ctx, userId);
  const { nextSlug, create: save } = internal.apps.internal;
  const target = { userId, name, github, teamId };
  let repo, githubRepositoryId;
  let from = 1;
  do {
    repo = await ctx.runQuery(nextSlug, { ...target, from });
    githubRepositoryId = await createRepo(repo.slug);
    from = repo.attempt + 1;
  } while (!githubRepositoryId);

  const { slug, attempt } = repo;
  const created = `Created GitHub repository ${github.owner}/${slug}`;
  const feedbackKey = newFeedbackKey();
  const feedbackKeyHash = await hashState(feedbackKey);
  const convexProject = await createConvexProject(slug, feedbackKey).catch(() => {
    throw new ConvexError(`${created}. Check Convex for project ${slug} before retrying.`);
  });
  const { projectId: convexProjectId, convexSiteUrl, deployKey, previewDeployKey } = convexProject;

  try {
    const publicKey = await getRepoPublicKey(slug);
    const encrypted = await ctx.runAction(internal.lib.secretsNode.prepareRepoSecrets, {
      publicKey: publicKey.key,
      deployKey,
      previewDeployKey,
    });
    await Promise.all(
      encrypted.map(({ name: secretName, encryptedValue }) =>
        putRepoSecret(slug, secretName, encryptedValue, publicKey.key_id),
      ),
    );
  } catch (error) {
    const reason =
      error instanceof ConvexError ? error.data : "Couldn’t configure GitHub Actions secrets.";
    throw new ConvexError(
      `${reason} ${created} and Convex project ${slug} (ID ${convexProjectId}). Check both before retrying.`,
    );
  }

  try {
    return await ctx.runMutation(save, {
      target: { ...target, from: attempt },
      githubRepoName: slug,
      githubRepositoryId,
      convexProjectId,
      convexSiteUrl,
      feedbackKeyHash,
      platforms: [...new Set(["web" as const, ...platforms])],
      features: features && [...new Set(features)],
    });
  } catch (error) {
    const reason = error instanceof ConvexError ? error.data : "Couldn’t confirm the app was saved.";
    throw new ConvexError(
      `${reason} ${created} and Convex project ${slug} (ID ${convexProjectId}). Check both before retrying.`,
    );
  }
}

export async function deleteApp(
  ctx: ActionCtx,
  { userId, appId }: { userId: Id<"users">; appId: Id<"apps"> },
): Promise<ObjectType<typeof deleteResult.fields>> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.");

  const { github, deleteRepo, deleteConvexProject } = await requireConnections(ctx, userId);
  ensure(
    github.owner.toLowerCase() === app.githubOwner.toLowerCase(),
    `Connect GitHub account ${app.githubOwner} to delete this app.`,
  );

  const deletedConvexProject = await deleteConvexProject(app.convexProjectId);
  const deletedGithubRepo = await deleteRepo(app.githubRepoName, app.githubRepositoryId);

  let deletedDeployments = 0;
  let deletedPreviews = 0;
  let deletedFiles = 0;
  for (;;) {
    const batch = await ctx.runMutation(internal.apps.internal.purgeRecords, { userId, appId });
    deletedDeployments += batch.deletedDeployments;
    deletedPreviews += batch.deletedPreviews;
    deletedFiles += batch.deletedFiles;
    if (batch.done) break;
  }

  return {
    appId,
    deletedGithubRepo,
    deletedConvexProject,
    deletedPreviews,
    deletedDeployments,
    deletedFiles,
  };
}
