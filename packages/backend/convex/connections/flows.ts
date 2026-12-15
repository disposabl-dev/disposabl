import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, httpAction, internalMutation, type ActionCtx } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { checkConvex, convexConnectionUrl, verifyTeam } from "../lib/convex";
import { ensure, hashState, HttpError, providers, type Provider } from "../lib/core";
import { checkGithub, githubAuthorizationUrl, verifyInstallation } from "../lib/github";
import { convex, github } from "../schema";
import { connectionKey, getConnections } from "./internal";

const providerArg = v.union(v.literal("github"), v.literal("convex"));
const validate = (flow: Doc<"connectionFlows"> | null, expected: Infer<typeof providerArg>) => { ensure(flow?.provider === expected && flow.expiresAt > Date.now(), "Invalid or expired connection link. Request a new link from Disposabl."); return flow; };

export const start = internalMutation({
  args: { userId: v.id("users"), provider: providerArg, stateHash: v.string(), expected: v.optional(v.string()) }, returns: v.null(),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    ensure(connectionKey((await getConnections(ctx, userId))?.[provider]) === expected, "Connections changed. Retry app creation.");
    const prev = await ctx.db.query("connectionFlows").withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", provider)).unique();
    if (prev) await ctx.db.delete("connectionFlows", prev._id);
    const expiresAt = Date.now() + 600_000, id = await ctx.db.insert("connectionFlows", { userId, provider, stateHash, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.connections.flows.expire, { id });
  },
});
export const expire = internalMutation({ args: { id: v.id("connectionFlows") }, returns: v.null(), handler: async (ctx, { id }) => { if (await ctx.db.get("connectionFlows", id)) await ctx.db.delete("connectionFlows", id); } });
export const claim = internalMutation({
  args: { stateHash: v.string(), provider: providerArg }, returns: v.object({ flowId: v.id("connectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = validate(await ctx.db.query("connectionFlows").withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash)).unique(), provider);
    await ctx.db.patch("connectionFlows", flow._id, { stateHash: "" });
    return { flowId: flow._id, userId: flow.userId };
  },
});
export const save = internalMutation({
  args: { flowId: v.id("connectionFlows"), connection: v.union(v.object({ github }), v.object({ convex })) }, returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const { userId, stateHash } = validate(await ctx.db.get("connectionFlows", flowId), "github" in connection ? "github" : "convex");
    ensure(stateHash === "", "Connection link was not claimed.");
    const existing = await getConnections(ctx, userId);
    if (existing) await ctx.db.patch("connections", existing._id, connection); else await ctx.db.insert("connections", { userId, ...connection });
    await ctx.db.delete("connectionFlows", flowId);
  },
});

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" }, text = (msg: string, status = 200) => new Response(msg, { status, headers });
export function callback(provider: Provider) {
  const name = providers[provider];
  return httpAction(async (ctx, request) => {
    try {
      const { origin, searchParams: p } = new URL(request.url), keys = [...p.keys()];
      ensure(origin === new URL(env.CONVEX_SITE_URL).origin && keys.length === new Set(keys).size, "Invalid connection link.", 400);
      ensure(!p.has("error"), `${name} authorization was cancelled or denied.`);
      const [state, selected, extra] = (p.get("state") ?? "").split("."), inst = p.get("installation_id"), id = inst ?? selected;
      ensure(/^[\da-f-]{36}$/.test(state) && extra === undefined && (selected === undefined || inst === null), "Invalid connection link.", 400);
      ensure(id === undefined || (provider === "github" && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(+id)), "Invalid connection link.", 400);
      ensure(provider !== "github" || p.get("setup_action") !== "request", "Ask a GitHub owner to approve the installation.");
      const code = p.get("code");
      if (inst && p.get("setup_action") === "update" && !code) return new Response(null, { status: 302, headers: { ...headers, Location: githubAuthorizationUrl(`${state}.${id}`) } });
      ensure(code && code.length <= 512, `Invalid ${name} authorization code.`, 400);
      const { flowId, userId } = await ctx.runMutation(internal.connections.flows.claim, { provider, stateHash: await hashState(state) });
      await ctx.runMutation(internal.connections.flows.save, { flowId, connection: provider === "github" ? { github: await verifyInstallation(code, userId, id) } : { convex: await verifyTeam(code, userId) } });
      return text(`${name} connected. You may close this window.`);
    } catch (e) {
      if (e instanceof HttpError) return text(e.data, e.status);
      if (e instanceof ConvexError && typeof e.data === "string") return text(e.data, 403);
      return text(`Couldn’t connect to ${name}. Please try again.`, 502);
    }
  });
}

export async function requireConnections(ctx: ActionCtx, userId: Id<"users">) {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  async function connect(provider: Provider): Promise<never> {
    const state = crypto.randomUUID(), link = provider === "convex" ? `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}` : `Connect your GitHub account or organization at https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}\nAlready installed? Use ${githubAuthorizationUrl(state)}`;
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash: await hashState(state), expected: connectionKey(saved?.[provider]) });
    throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
  }
  const ghConn = saved?.github ?? (await connect("github")), cxConn = saved?.convex ?? (await connect("convex"));
  const [gh, cx] = await Promise.all([checkGithub(userId, ghConn, (t) => ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: ghConn.installationId, ...t }).then(() => {})), checkConvex(userId, cxConn)]);
  if (!gh) return connect("github");
  if (!cx) return connect("convex");
  return { github: ghConn, teamId: cxConn.teamId, ...gh, ...cx };
}
