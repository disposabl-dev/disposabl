import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { env, httpAction, internalQuery, type ActionCtx } from "../_generated/server";
import { internalMutation } from "../functions";
import { checkConvex, convexConnectionUrl, verifyTeam } from "../lib/convex";
import { ensure, hashState, HttpError, providers, type Provider } from "../lib/core";
import { checkGithub, githubAuthorizationUrl, githubInstallationUrl, listEligibleInstallations, verifyInstallation, type EligibleInstallation } from "../lib/github";
import { connectionFlow } from "../machines";
import { convex, github } from "../schema";
import { oauthProvider } from "../states";
import { fromLibConvex } from "../v2/lib/convex";
import { fromLibGithub } from "../v2/lib/github";
import { connectionKey, getConnections } from "./internal";

const EXPIRED_MSG = "Invalid or expired connection link. Request a new link from Disposabl.";

export const checkPending = internalQuery({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await ctx.db.query("connectionFlows").withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash)).unique();
    return flow && flow.provider === provider && flow.state.kind === "pending" ? flow.state.expiresAt : null;
  },
});

export const start = internalMutation({
  args: { userId: v.id("users"), provider: oauthProvider, stateHash: v.string(), expected: v.optional(v.string()) },
  returns: v.id("connectionFlows"),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    ensure(connectionKey((await getConnections(ctx, userId))?.[provider]) === expected, "Connections changed. Retry app creation.");
    for (const kind of ["pending", "claimed"] as const) {
      const active = await ctx.db
        .query("connectionFlows")
        .withIndex("by_userId_and_provider_and_state", (q) => q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind))
        .collect();
      for (const prev of active) {
        await connectionFlow.trySend(ctx, prev._id, { type: "SUPERSEDE" });
      }
    }
    const created = await connectionFlow.create(ctx, { userId, provider }, { type: "START", stateHash });
    return created.id;
  },
});

export const claim = internalMutation({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.object({ flowId: v.id("connectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await ctx.db.query("connectionFlows").withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash)).unique();
    ensure(flow && flow.provider === provider && flow.state.kind === "pending", EXPIRED_MSG);
    ensure(await ctx.db.get("users", flow.userId), EXPIRED_MSG);
    const res = await connectionFlow.trySend(ctx, flow._id, { type: "CLAIM" });
    ensure(res.status === "done", EXPIRED_MSG);
    return { flowId: flow._id, userId: flow.userId };
  },
});

export const save = internalMutation({
  args: { flowId: v.id("connectionFlows"), connection: v.union(v.object({ github }), v.object({ convex })) },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const flow = await ctx.db.get("connectionFlows", flowId);
    const expected: Infer<typeof oauthProvider> = "github" in connection ? "github" : "convex";
    ensure(flow && flow.provider === expected && flow.state.kind === "claimed", EXPIRED_MSG);
    ensure(await ctx.db.get("users", flow.userId), EXPIRED_MSG);
    const res = await connectionFlow.trySend(ctx, flowId, { type: "COMPLETE", connection });
    ensure(res.status === "done", EXPIRED_MSG);
    return null;
  },
});

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" },
  htmlHeaders = {
    ...headers,
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  },
  text = (msg: string, status = 200) => new Response(msg, { status, headers });

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function renderGithubPicker(state: string, installations: EligibleInstallation[]) {
  const items = installations
    .map((inst) => {
      const href = esc(githubAuthorizationUrl(`${state}.${inst.id}`));
      const kind = inst.type === "User" ? "Personal" : "Organization";
      return `<a class="item" href="${href}"><span class="meta"><strong>${esc(inst.owner)}</strong><span>${kind}</span></span><span class="chev" aria-hidden="true">&#8250;</span></a>`;
    })
    .join("");
  const installHref = esc(githubInstallationUrl(state));
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect GitHub — Disposabl</title><style>:root{color-scheme:light dark;--bg:#fff;--card:#f6f6f7;--border:rgba(0,0,0,.1);--ink:#111;--muted:#666;--hover:rgba(0,0,0,.04)}@media(prefers-color-scheme:dark){:root{--bg:#0b0b0d;--card:#16161a;--border:rgba(255,255,255,.12);--ink:#f5f5f7;--muted:#9a9aa6;--hover:rgba(255,255,255,.06)}}*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:20px;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}.wrap{width:100%;max-width:420px}h1{margin:0 0 6px;font-size:22px;letter-spacing:-.02em}p{margin:0 0 18px;font-size:14px;color:var(--muted);line-height:1.45}.list{border:1px solid var(--border);border-radius:14px;background:var(--card);overflow:hidden}.item{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:56px;padding:12px 16px;color:inherit;text-decoration:none;border-top:1px solid var(--border)}.item:first-child{border-top:0}.item:hover,.item:focus-visible{background:var(--hover)}.meta{display:flex;flex-direction:column;gap:2px;min-width:0}.meta strong{font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta span{font-size:12.5px;color:var(--muted)}.chev{font-size:20px;color:var(--muted);line-height:1}.alt{display:block;margin-top:14px;padding:12px 14px;text-align:center;border:1px solid var(--border);border-radius:12px;color:var(--ink);text-decoration:none;font-size:14px;font-weight:500}.alt:hover,.alt:focus-visible{background:var(--hover)}</style></head><body><main class="wrap"><h1>Connect GitHub</h1><p>Choose which account or organization Disposabl should use for your apps.</p><div class="list">${items}</div><a class="alt" href="${installHref}">Install on another account or organization</a></main></body></html>`;
  return new Response(body, { status: 200, headers: htmlHeaders });
}

export function callback(provider: Provider) {
  const name = providers[provider];
  return httpAction(async (ctx, request) => {
    try {
      const { origin, searchParams: p } = new URL(request.url),
        keys = [...p.keys()];
      ensure(origin === new URL(env.CONVEX_SITE_URL).origin && keys.length === new Set(keys).size, "Invalid connection link.", 400);
      ensure(!p.has("error"), `${name} authorization was cancelled or denied.`);
      const [state, selected, extra] = (p.get("state") ?? "").split("."),
        inst = p.get("installation_id"),
        id = inst ?? selected;
      ensure(/^[\da-f-]{36}$/.test(state) && extra === undefined && (selected === undefined || inst === null), "Invalid connection link.", 400);
      ensure(id === undefined || (provider === "github" && /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(+id)), "Invalid connection link.", 400);
      ensure(provider !== "github" || p.get("setup_action") !== "request", "Ask a GitHub owner to approve the installation.");
      const code = p.get("code"),
        setup = p.get("setup_action");
      if (provider === "github" && inst && !code && (setup === "update" || setup === "install")) {
        return new Response(null, { status: 302, headers: { ...headers, Location: githubAuthorizationUrl(`${state}.${id}`) } });
      }
      ensure(code && code.length <= 512, `Invalid ${name} authorization code.`, 400);
      const stateHash = await hashState(state);
      if (provider === "github" && !id) {
        const expiresAt =
          (await ctx.runQuery(internal.connections.flows.checkPending, { provider, stateHash })) ??
          (await ctx.runQuery(internal.v2.connections.internal.checkPendingFlow, { provider, stateHash }));
        ensure(expiresAt !== null && expiresAt > Date.now(), EXPIRED_MSG);
        const eligible = await listEligibleInstallations(code);
        if (eligible.length === 0) {
          return new Response(null, { status: 302, headers: { ...headers, Location: githubInstallationUrl(state) } });
        }
        return renderGithubPicker(state, eligible);
      }
      const isV2 = (await ctx.runQuery(internal.v2.connections.internal.checkPendingFlow, { provider, stateHash })) !== null;
      if (isV2) {
        const { flowId, userId } = await ctx.runMutation(internal.v2.connections.internal.claimFlow, { provider, stateHash });
        await ctx.runMutation(internal.v2.connections.internal.saveFlow, {
          flowId,
          connection:
            provider === "github"
              ? { github: fromLibGithub(await verifyInstallation(code, userId, id)) }
              : { convex: fromLibConvex(await verifyTeam(code, userId)) },
        });
      } else {
        const { flowId, userId } = await ctx.runMutation(internal.connections.flows.claim, { provider, stateHash });
        await ctx.runMutation(internal.connections.flows.save, {
          flowId,
          connection: provider === "github" ? { github: await verifyInstallation(code, userId, id) } : { convex: await verifyTeam(code, userId) },
        });
      }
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
    const state = crypto.randomUUID(),
      link =
        provider === "convex"
          ? `Connect your personal or shared Convex team at ${convexConnectionUrl(state)}`
          : `Connect your GitHub account or organization at ${githubAuthorizationUrl(state)}\nNeed to install the app on a new account or organization? Use ${githubInstallationUrl(state)}`;
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash: await hashState(state), expected: connectionKey(saved?.[provider]) });
    throw new ConvexError(`Only open your own private connection link. Do not share it.\n${link}`);
  }
  const ghConn = saved?.github ?? (await connect("github")),
    cxConn = saved?.convex ?? (await connect("convex"));
  const [gh, cx] = await Promise.all([
    checkGithub(userId, ghConn, (t) => ctx.runMutation(internal.connections.internal.updateGithubTokens, { userId, installationId: ghConn.installationId, ...t }).then(() => {})),
    checkConvex(userId, cxConn),
  ]);
  if (!gh) return connect("github");
  if (!cx) return connect("convex");
  return { github: ghConn, teamId: cxConn.teamId, ...gh, ...cx };
}
