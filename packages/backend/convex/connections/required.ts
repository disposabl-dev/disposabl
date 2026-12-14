import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { checkConvex, convexConnectionUrl, createConvexProject } from "../lib/convex";
import { checkGithub, githubAuthorizationUrl, repositoryCreator } from "../lib/github";
import type { Provider } from "../lib/oauth";
import { hashState } from "./flows";
import { githubIdentity } from "./internal";

function connectionLink(provider: Provider, state: string) {
  if (provider === "convex")
    return `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}`;
  const install = `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`;
  return `Connect your GitHub account or organization at ${install}\nAlready installed? Use your personal account or your only organization at ${githubAuthorizationUrl(state)}`;
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const { github, convex } = (await ctx.runQuery(internal.connections.internal.get, { userId })) ?? {};
  async function connect(provider: Provider): Promise<never> {
    const state = crypto.randomUUID();
    const link = connectionLink(provider, state);
    const stateHash = await hashState(state);
    const expected = provider === "github" ? githubIdentity(github) : convex?.sealedAccessToken;
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash, expected });
    throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
  }

  if (!github) return connect("github");
  if (!convex) return connect("convex");
  const [access, token] = await Promise.all([checkGithub(github), checkConvex(userId, convex)]);
  if (!access) return connect("github");
  if (!token) return connect("convex");
  const createGithubRepo = await repositoryCreator(access, github);
  if (!createGithubRepo) return connect("github");
  const { teamId } = convex;
  return {
    github,
    teamId,
    createGithubRepo,
    createProject: (slug: string) => createConvexProject(token, teamId, slug),
  };
}
