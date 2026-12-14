import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { checkConvex, convexConnectionUrl } from "../lib/convex";
import { checkGithub, githubAuthorizationUrl, githubConnectionUrl, repositoryCreator } from "../lib/github";
import { githubIdentity, hashState } from "./flows";

async function connect(
  ctx: ActionCtx,
  userId: Id<"users">,
  provider: "github" | "convex",
  expected?: string,
): Promise<never> {
  const state = crypto.randomUUID();
  const link =
    provider === "github"
      ? `Connect your GitHub account or organization at ${githubConnectionUrl(state)}\nAlready installed? Use your personal account if available, otherwise your only organization, at ${githubAuthorizationUrl(state)}`
      : `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}`;
  const stateHash = await hashState(state);
  await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash, expected });
  throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const { github, convex } = (await ctx.runQuery(internal.connections.internal.get, { userId })) ?? {};
  if (!github) return connect(ctx, userId, "github");
  if (!convex) return connect(ctx, userId, "convex");
  const [access, convexToken] = await Promise.all([checkGithub(github), checkConvex(userId, convex)]);
  if (!access) return connect(ctx, userId, "github", githubIdentity(github));
  if (!convexToken) return connect(ctx, userId, "convex", convex.sealedAccessToken);
  const createGithubRepo = await repositoryCreator(access, github);
  if (!createGithubRepo) return connect(ctx, userId, "github", githubIdentity(github));
  return { github, createGithubRepo, convexToken, teamId: convex.teamId };
}
