import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";
import { ensure } from "../lib/errors";
import { convex, github } from "../schema";
import { getConnections, connectionKey } from "./internal";

const provider = v.union(v.literal("github"), v.literal("convex"));
const lifetime = 10 * 60_000;

export async function hashState(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export const start = internalMutation({
  args: { userId: v.id("users"), provider, stateHash: v.string(), expected: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    const saved = await getConnections(ctx, userId);
    ensure(connectionKey(saved?.[provider]) === expected, "Connections changed. Retry app creation.");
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
  ensure(
    flow?.provider === expected && flow.expiresAt > Date.now(),
    "Invalid or expired connection link. Request a new link from Disposabl.",
  );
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

export const save = internalMutation({
  args: { flowId: v.id("connectionFlows"), connection: v.union(v.object({ github }), v.object({ convex })) },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const provider = "github" in connection ? "github" : "convex";
    const { userId, stateHash } = validate(await ctx.db.get("connectionFlows", flowId), provider);
    ensure(stateHash === "", "Connection link was not claimed.");
    const existing = await getConnections(ctx, userId);
    if (existing) await ctx.db.patch("connections", existing._id, connection);
    else await ctx.db.insert("connections", { userId, ...connection });
    await ctx.db.delete("connectionFlows", flowId);
  },
});
