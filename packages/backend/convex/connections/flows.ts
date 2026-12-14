import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { provider } from "../schema";

const lifetime = 10 * 60_000;

export function githubIdentity(connection: Doc<"connections">["github"]) {
  if (!connection) return;
  const { installationId, owner, member } = connection;
  return `${installationId}:${owner}:${member.id}:${member.login}`;
}

export async function hashState(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export const start = internalMutation({
  args: { userId: v.id("users"), provider, stateHash: v.string(), expected: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
    const current = provider === "github" ? githubIdentity(saved?.github) : saved?.convex?.sealedAccessToken;
    if (current !== expected) throw new ConvexError("Connections changed. Retry app creation.");
    const previous = await ctx.db
      .query("connectionFlows")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", provider))
      .unique();
    if (previous) await ctx.db.delete("connectionFlows", previous._id);

    const expiresAt = Date.now() + lifetime;
    const id = await ctx.db.insert("connectionFlows", { userId, provider, stateHash, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.connections.flows.expire, { id });
  },
});

export const expire = internalMutation({
  args: { id: v.id("connectionFlows") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get("connectionFlows", id)) await ctx.db.delete("connectionFlows", id);
  },
});

function validate(flow: Doc<"connectionFlows"> | null, expected: Infer<typeof provider>) {
  if (!flow || flow.provider !== expected || flow.expiresAt <= Date.now()) {
    throw new ConvexError("Invalid or expired connection link. Request a new link from Disposabl.");
  }
  return flow;
}

export const claim = internalMutation({
  args: { stateHash: v.string(), provider },
  returns: v.object({ flowId: v.id("connectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await ctx.db
      .query("connectionFlows")
      .withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash))
      .unique();
    const { _id: flowId, userId } = validate(flow, provider);
    // Invalidate the link before OAuth, retaining the row so a newer request can cancel this one.
    await ctx.db.patch("connectionFlows", flowId, { stateHash: "" });
    return { flowId, userId };
  },
});

export async function consume(ctx: MutationCtx, id: Id<"connectionFlows">, expected: Infer<typeof provider>) {
  const flow = validate(await ctx.db.get("connectionFlows", id), expected);
  await ctx.db.delete("connectionFlows", id);
  return flow.userId;
}
