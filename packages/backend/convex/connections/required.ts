import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { checkConvex, convexConnectionUrl } from "../lib/convex";
import { checkGithub, githubAuthorizationUrl, githubConnectionUrl } from "../lib/github";
import { hashState } from "./flows";

export async function connect(
  ctx: ActionCtx,
  userId: Id<"users">,
  provider: "github" | "convex",
  expected?: string,
): Promise<never> {
  const state = crypto.randomUUID();
  const link =
    provider === "github"
      ? `Connect your GitHub organization at ${githubConnectionUrl(state)}\nAlready installed? ${githubAuthorizationUrl(state)}`
      : `Connect your Convex team at ${convexConnectionUrl(state)}`;
  await ctx.runMutation(internal.connections.flows.start, {
    userId,
    provider,
    stateHash: await hashState(state),
    expected,
  });
  throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved?.github) return connect(ctx, userId, "github");
  if (!saved.convex) return connect(ctx, userId, "convex");
  const { github, convex } = saved;
  const [githubToken, convexToken] = await Promise.all([checkGithub(github), checkConvex(userId, convex)]);
  if (!githubToken) return connect(ctx, userId, "github", github.installationId);
  if (!convexToken) return connect(ctx, userId, "convex", convex.sealedAccessToken);
  return { github, convex, githubToken, convexToken };
}
