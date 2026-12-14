import { checkValue } from "@convex-dev/mcp";
import { feedbackPayload, mintGitHubAppToken, publishToGitHub, type FeedbackPayload } from "@disposabl/kit/server/feedback";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction, internalQuery } from "../_generated/server";
import { hashState } from "../connections/flows";
import { getConnections } from "../connections/internal";

export const feedbackTarget = internalQuery({
  args: { keyHash: v.string() },
  returns: v.union(v.null(), v.object({ githubOwner: v.string(), githubRepoName: v.string(), githubRepositoryId: v.number(), installationId: v.optional(v.string()) })),
  handler: async (ctx, { keyHash }) => {
    const app = await ctx.db.query("apps").withIndex("by_feedbackKeyHash", (q) => q.eq("feedbackKeyHash", keyHash)).unique();
    if (!app) return null;
    const gh = app.githubInstallationId ? undefined : (await getConnections(ctx, app.userId))?.github;
    return {
      githubOwner: app.githubOwner,
      githubRepoName: app.githubRepoName,
      githubRepositoryId: app.githubRepositoryId,
      installationId: app.githubInstallationId ?? (gh?.owner === app.githubOwner ? gh.installationId : undefined),
    };
  },
});

export const relayFeedback = httpAction(async (ctx, request) => {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = checkValue(feedbackPayload, await request.json().catch(() => null));
  if (!parsed.ok) return Response.json({ error: "invalid_arguments" }, { status: 400 });
  const target = await ctx.runQuery(internal.deployments.feedback.feedbackTarget, { keyHash: await hashState(match[1]) });
  if (!target) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!target.installationId) return Response.json({ error: "not_found" }, { status: 404 });
  if (!env.GITHUB_CLIENT_ID?.trim() || !env.GITHUB_APP_PRIVATE_KEY?.trim()) return Response.json({ error: "unavailable" }, { status: 503 });
  const payload = parsed.value as FeedbackPayload;
  const token = await mintGitHubAppToken(
    env.GITHUB_CLIENT_ID.trim(),
    env.GITHUB_APP_PRIVATE_KEY.trim(),
    { installationId: target.installationId, repositoryId: target.githubRepositoryId },
    payload.attachments.length > 0,
  );
  if (!token) return Response.json({ error: "github_token_failed" }, { status: 502 });
  return Response.json({ status: "ok", ...(await publishToGitHub(token, target.githubOwner, target.githubRepoName, payload)) });
});
