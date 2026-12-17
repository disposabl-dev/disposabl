import { internalAction } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import { internal } from "../_generated/api";

const userArgs = { userId: v.id("users") };

export const start = internalAction({
  platforms: true,
  description: "Start or resume your 10-device Boat Peach Canvas and return its private hosted URL.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: v.object({
    canvasUrl: v.string(),
    sandboxId: v.string(),
    snapshot: v.string(),
    ttlSeconds: v.number(),
  }),
  handler: async (ctx, args): Promise<{ canvasUrl: string; sandboxId: string; snapshot: string; ttlSeconds: number }> =>
    ctx.runAction(internal.devices.node.startSession, args),
});

export const heartbeat = internalAction({
  platforms: true,
  description: "Extend the active idle TTL for your running 10-device Boat sandbox.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: v.object({ ok: v.boolean(), ttlSeconds: v.number() }),
  handler: async (ctx, args): Promise<{ ok: boolean; ttlSeconds: number }> =>
    ctx.runAction(internal.devices.node.heartbeatSession, args),
});

export const stop = internalAction({
  platforms: true,
  description:
    "Stop and snapshot your 10-device Boat sandbox to pause compute billing. Refuses while active tunnels or a cloud agent run are connected unless force is true.",
  args: { ...userArgs, force: v.optional(v.boolean()) },
  returns: v.object({
    ok: v.boolean(),
    stopped: v.boolean(),
    reason: v.optional(v.string()),
    activeTunnels: v.optional(v.array(v.number())),
    activeAgent: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    ok: boolean;
    stopped: boolean;
    reason?: string;
    activeTunnels?: number[];
    activeAgent?: boolean;
  }> => ctx.runAction(internal.devices.node.stopSession, args),
});
