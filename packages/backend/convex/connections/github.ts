import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction, internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { githubConnectionUrl, verifyInstallation } from "../lib/github";
import { github } from "../schema";
import { getConnections } from "./internal";

async function hash(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export const start = internalMutation({
  args: { userId: v.id("users") },
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const previous = await ctx.db
      .query("connectionFlows")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", "github"))
      .unique();
    if (previous) await ctx.db.delete("connectionFlows", previous._id);

    const state = crypto.randomUUID();
    const expiresAt = Date.now() + 10 * 60_000;
    const id = await ctx.db.insert("connectionFlows", {
      userId,
      provider: "github",
      stateHash: await hash(state),
      expiresAt,
    });
    await ctx.scheduler.runAt(expiresAt, internal.connections.github.expire, { id });
    return githubConnectionUrl(state);
  },
});

export const expire = internalMutation({
  args: { id: v.id("connectionFlows") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get("connectionFlows", id)) await ctx.db.delete("connectionFlows", id);
  },
});

async function pending(ctx: QueryCtx, stateHash: string, now: number) {
  const flow = await ctx.db
    .query("connectionFlows")
    .withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash))
    .unique();
  return flow?.provider === "github" && flow.expiresAt > now ? flow : null;
}

export const isPending = internalQuery({
  args: { stateHash: v.string(), now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { stateHash, now }) => !!(await pending(ctx, stateHash, now)),
});

export const save = internalMutation({
  args: { stateHash: v.string(), github },
  returns: v.boolean(),
  handler: async (ctx, { stateHash, github }) => {
    const flow = await pending(ctx, stateHash, Date.now());
    if (!flow || !(await ctx.db.get("users", flow.userId))) return false;
    const { userId } = flow;
    const existing = await getConnections(ctx, { userId });
    if (existing) await ctx.db.patch("connections", existing._id, { github });
    else await ctx.db.insert("connections", { userId, github });
    await ctx.db.delete("connectionFlows", flow._id);
    return true;
  },
});

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export const callback = httpAction(async (ctx, request) => {
  const { origin, searchParams: params } = new URL(request.url);
  if (origin !== new URL(env.CONVEX_SITE_URL).origin || params.size !== new Set(params.keys()).size) {
    return text("Invalid GitHub callback URL.", 400);
  }
  if (params.get("setup_action") === "request") {
    return text("Ask a GitHub organization owner to approve the installation.", 403);
  }
  if (params.has("error")) return text("GitHub authorization was cancelled or denied.", 403);

  const state = params.get("state");
  const code = params.get("code");
  const installationId = params.get("installation_id") ?? "";
  if (!state || state.length !== 36 || !code || code.length > 512) {
    return text("Invalid GitHub authorization. Request a new connection link from Disposabl.", 400);
  }
  if (!/^[1-9]\d{0,15}$/.test(installationId) || !Number.isSafeInteger(Number(installationId))) {
    return text("Invalid GitHub installation ID.", 400);
  }

  try {
    const stateHash = await hash(state);
    const expired = "This connection link is invalid or expired. Request a new link from Disposabl.";
    if (!(await ctx.runQuery(internal.connections.github.isPending, { stateHash, now: Date.now() }))) {
      return text(expired, 400);
    }
    const github = await verifyInstallation(installationId, code);
    const saved = await ctx.runMutation(internal.connections.github.save, { stateHash, github });
    return saved ? text("GitHub connected. You may close this window.", 200) : text(expired, 400);
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
    return text("Couldn’t connect to GitHub. Please try again.", 502);
  }
});
