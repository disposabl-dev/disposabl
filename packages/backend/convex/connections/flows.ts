import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "../_generated/server";
import { provider } from "../schema";

const lifetime = 10 * 60_000;

export async function hashState(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export const start = internalMutation({
  args: { userId: v.id("users"), provider },
  returns: v.string(),
  handler: async (ctx, { userId, provider }) => {
    const previous = await ctx.db
      .query("connectionFlows")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId).eq("provider", provider))
      .unique();
    if (previous) await ctx.db.delete("connectionFlows", previous._id);

    const state = crypto.randomUUID();
    const expiresAt = Date.now() + lifetime;
    const stateHash = await hashState(state);
    const id = await ctx.db.insert("connectionFlows", { userId, provider, stateHash, expiresAt });
    await ctx.scheduler.runAt(expiresAt, internal.connections.flows.expire, { id });
    return state;
  },
});

export const expire = internalMutation({
  args: { id: v.id("connectionFlows") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (await ctx.db.get("connectionFlows", id)) await ctx.db.delete("connectionFlows", id);
  },
});

function validate(flow: Doc<"connectionFlows"> | null, expected: Infer<typeof provider>, now: number) {
  if (!flow || flow.provider !== expected || flow.expiresAt <= now) {
    throw new ConvexError("Invalid or expired connection link. Request a new link from Disposabl.");
  }
  return flow;
}

export const find = internalQuery({
  args: { stateHash: v.string(), provider, now: v.number() },
  returns: v.object({ flowId: v.id("connectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider, now }) => {
    const flow = await ctx.db
      .query("connectionFlows")
      .withIndex("by_stateHash", (q) => q.eq("stateHash", stateHash))
      .unique();
    const { _id: flowId, userId } = validate(flow, provider, now);
    return { flowId, userId };
  },
});

export async function consume(ctx: MutationCtx, id: Id<"connectionFlows">, expected: Infer<typeof provider>) {
  const flow = validate(await ctx.db.get("connectionFlows", id), expected, Date.now());
  await ctx.db.delete("connectionFlows", id);
  return flow.userId;
}
