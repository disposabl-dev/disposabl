import { ConvexError } from "convex/values";
import { hashState } from "./flows";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { convexConnectionUrl } from "../lib/convex";
import { githubAuthorizationUrl, githubConnectionUrl } from "../lib/github";

async function connect(ctx: ActionCtx, userId: Id<"users">, provider: "github" | "convex"): Promise<never> {
  const state = crypto.randomUUID();
  const link =
    provider === "github"
      ? `Connect your GitHub organization at ${githubConnectionUrl(state)}\nAlready installed? ${githubAuthorizationUrl(state)}`
      : `Connect your Convex team at ${convexConnectionUrl(state)}`;
  await ctx.runMutation(internal.connections.flows.start, {
    userId,
    provider,
    stateHash: await hashState(state),
  });
  throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved?.github) return connect(ctx, userId, "github");
  if (!saved.convex) return connect(ctx, userId, "convex");
  return { github: saved.github, convex: saved.convex };
}
