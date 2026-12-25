import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { internalMutation, internalQuery } from "../../functions";
import { checkConvex, convexConnectionUrl } from "../../lib/convex";
import { ensure, hashState, type Provider } from "../../lib/core";
import { checkGithub, githubAuthorizationUrl, githubInstallationUrl } from "../../lib/github";
import { v2ConnectionFlow } from "../../machines";
import { v2Convex, v2Github } from "../../schema";
import { oauthProvider } from "../../states";
import { toLibConvex, toLibGithub, v2ConnectionKey } from "./helpers";
import { getV2Connections } from "./internal";

const EXPIRED_MSG = "Invalid or expired connection link. Request a new link from Disposabl.";

export const checkPending = internalQuery({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await ctx.db
      .query("v2ConnectionFlows")
      .withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash))
      .unique();
    return flow && flow.provider === provider && flow.state.kind === "pending" ? flow.state.expiresAt : null;
  },
});

export const start = internalMutation({
  args: {
    userId: v.id("users"),
    provider: oauthProvider,
    stateHash: v.string(),
    expected: v.optional(v.string()),
  },
  returns: v.id("v2ConnectionFlows"),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    ensure(
      v2ConnectionKey((await getV2Connections(ctx, userId))?.[provider]) === expected,
      "Connections changed. Retry connection.",
    );
    for (const kind of ["pending", "claimed"] as const) {
      const active = await ctx.db
        .query("v2ConnectionFlows")
        .withIndex("by_userId_and_provider_and_state", (q) =>
          q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
        )
        .collect();
      for (const prev of active) {
        await v2ConnectionFlow.trySend(ctx, prev._id, { type: "SUPERSEDE" });
      }
    }
    const created = await v2ConnectionFlow.create(ctx, { userId, provider }, { type: "START", stateHash });
    return created.id;
  },
});

export const claim = internalMutation({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.object({ flowId: v.id("v2ConnectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await ctx.db
      .query("v2ConnectionFlows")
      .withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash))
      .unique();
    ensure(flow && flow.provider === provider && flow.state.kind === "pending", EXPIRED_MSG);
    ensure(await ctx.db.get("users", flow.userId), EXPIRED_MSG);
    const res = await v2ConnectionFlow.trySend(ctx, flow._id, { type: "CLAIM" });
    ensure(res.status === "done", EXPIRED_MSG);
    return { flowId: flow._id, userId: flow.userId };
  },
});

export const save = internalMutation({
  args: {
    flowId: v.id("v2ConnectionFlows"),
    connection: v.union(v.object({ github: v2Github }), v.object({ convex: v2Convex })),
  },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const flow = await ctx.db.get("v2ConnectionFlows", flowId);
    const expected: Infer<typeof oauthProvider> = "github" in connection ? "github" : "convex";
    ensure(flow && flow.provider === expected && flow.state.kind === "claimed", EXPIRED_MSG);
    ensure(await ctx.db.get("users", flow.userId), EXPIRED_MSG);
    const res = await v2ConnectionFlow.trySend(ctx, flowId, { type: "COMPLETE", connection });
    ensure(res.status === "done", EXPIRED_MSG);
    return null;
  },
});

export async function requireV2Connections(ctx: ActionCtx, userId: Id<"users">) {
  const saved = await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  async function connect(provider: Provider): Promise<never> {
    const state = crypto.randomUUID();
    const link =
      provider === "convex"
        ? `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}`
        : `Connect your GitHub account or organization at ${githubAuthorizationUrl(state)}\nNeed to install the app on a new account or organization? Use ${githubInstallationUrl(state)}`;
    await ctx.runMutation(internal.v2.connections.flows.start, {
      userId,
      provider,
      stateHash: await hashState(state),
      expected: v2ConnectionKey(saved?.[provider]),
    });
    throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
  }

  const ghConn = saved?.github ?? (await connect("github"));
  const cxConn = saved?.convex ?? (await connect("convex"));
  const [gh, cx] = await Promise.all([
    checkGithub(userId, toLibGithub(ghConn), async (tokens) => {
      await ctx.runMutation(internal.v2.connections.internal.updateGithubTokens, {
        userId,
        installationId: ghConn.installationId,
        userToken: tokens.sealedUserToken,
        refreshToken: tokens.sealedRefreshToken,
      });
    }),
    checkConvex(userId, toLibConvex(cxConn)),
  ]);
  if (!gh) return connect("github");
  if (!cx) return connect("convex");
  return { github: ghConn, teamId: cxConn.teamId, ...gh, ...cx };
}
