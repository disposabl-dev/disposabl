import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v, type ObjectType } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalMutation, internalQuery, mutation, type QueryCtx } from "../_generated/server";
import { authorizationUrl, verifyInstallation } from "../lib/github";
import { github } from "../schema";
import { getConnections } from "./internal";

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function hash(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64Url(new Uint8Array(digest));
}

export const start = mutation({
  args: { installationId: v.string() },
  returns: v.object({ url: v.string(), state: v.string(), verifier: v.string() }),
  handler: async (ctx, { installationId }) => {
    const userId = await requireUserId(ctx);
    if (!/^[1-9]\d{0,15}$/.test(installationId) || !Number.isSafeInteger(Number(installationId))) {
      throw new ConvexError("Invalid GitHub installation.");
    }

    const state = `${installationId}.${base64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const url = authorizationUrl(state, await hash(verifier));
    const previous = await ctx.db
      .query("connectionFlows")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", "github"))
      .unique();
    if (previous) await ctx.db.delete("connectionFlows", previous._id);

    const expiresAt = Date.now() + 10 * 60_000;
    const id = await ctx.db.insert("connectionFlows", {
      userId,
      provider: "github",
      stateHash: await hash(`${state}.${verifier}`),
      expiresAt,
    });
    await ctx.scheduler.runAt(expiresAt, internal.connections.github.expire, { id });
    return { url, state, verifier };
  },
});

export const expire = internalMutation({
  args: { id: v.id("connectionFlows") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get("connectionFlows", id)) await ctx.db.delete("connectionFlows", id);
  },
});

const flow = { userId: v.id("users"), stateHash: v.string() };

async function pending(ctx: QueryCtx, { userId, stateHash }: ObjectType<typeof flow>, now: number) {
  const row = await ctx.db
    .query("connectionFlows")
    .withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash))
    .unique();
  if (row?.provider !== "github" || row.userId !== userId || row.expiresAt <= now) {
    throw new ConvexError("This GitHub connection request is invalid or expired. Start again.");
  }
  return row;
}

export const check = internalQuery({
  args: { ...flow, now: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await pending(ctx, args, args.now);
  },
});

export const save = internalMutation({
  args: { ...flow, github },
  returns: v.null(),
  handler: async (ctx, { github, ...args }) => {
    const request = await pending(ctx, args, Date.now());
    if (!(await ctx.db.get("users", args.userId))) throw new ConvexError("Account unavailable.");
    const existing = await getConnections(ctx, args);
    if (existing) await ctx.db.patch("connections", existing._id, { github });
    else await ctx.db.insert("connections", { userId: args.userId, github });
    await ctx.db.delete("connectionFlows", request._id);
  },
});

export const complete = action({
  args: { state: v.string(), verifier: v.string(), code: v.string() },
  returns: v.string(),
  handler: async (ctx, { state, verifier, code }): Promise<string> => {
    const userId = await requireUserId(ctx);
    if (!code || code.length > 512 || state.length > 60 || verifier.length !== 43) {
      throw new ConvexError("Invalid GitHub authorization.");
    }
    const args = { userId, stateHash: await hash(`${state}.${verifier}`) };
    await ctx.runQuery(internal.connections.github.check, { ...args, now: Date.now() });
    const github = await verifyInstallation(state.split(".")[0], code, verifier);
    await ctx.runMutation(internal.connections.github.save, { ...args, github });
    return github.owner;
  },
});
