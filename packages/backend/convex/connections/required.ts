import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { checkConvex, convexConnectionUrl } from "../lib/convex";
import { checkGithub, githubAuthorizationUrl } from "../lib/github";
import type { Provider } from "../lib/oauth";
import { hashState } from "./flows";
import { connectionKey } from "./internal";

function connectionLink(provider: Provider, state: string) {
  if (provider === "convex")
    return `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}`;
  const install = `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;
  return `Connect your GitHub account or organization at ${install}\nAlready installed? Use your personal account or your only organization at ${githubAuthorizationUrl(state)}`;
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  async function connect(provider: Provider): Promise<never> {
    const state = crypto.randomUUID();
    const link = connectionLink(provider, state);
    const stateHash = await hashState(state);
    const expected = connectionKey(saved?.[provider]);
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash, expected });
    throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
  }

  const github = saved?.github ?? (await connect("github"));
  const convex = saved?.convex ?? (await connect("convex"));
  const [githubActions, createConvexProject] = await Promise.all([
    checkGithub(userId, github, async (tokens) => {
      await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
        userId,
        installationId: github.installationId,
        ...tokens,
      });
    }),
    checkConvex(userId, convex),
  ]);
  if (!githubActions) return connect("github");
  if (!createConvexProject) return connect("convex");
  return { github, teamId: convex.teamId, ...githubActions, createConvexProject };
}
