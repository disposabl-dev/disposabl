import { internalAction } from "@disposabl/kit/server/lib/functions";
import { v } from "convex/values";
import { internal } from "../_generated/api";

const userArgs = { userId: v.id("users") };

export const start = internalAction({
  platforms: true,
  description: "Start or resume your 10-device sandbox Peach Canvas (Boat or Cubicle) and return its private hosted URL.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: v.object({
    canvasUrl: v.string(),
    browserUrl: v.optional(v.string()),
    previewToken: v.optional(v.string()),
    authMode: v.union(v.literal("boat_cookie"), v.literal("cubicle_token")),
    provider: v.union(v.literal("boat"), v.literal("cubicle")),
    sandboxId: v.string(),
    snapshot: v.string(),
    ttlSeconds: v.number(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    canvasUrl: string;
    browserUrl?: string;
    previewToken?: string;
    authMode: "boat_cookie" | "cubicle_token";
    provider: "boat" | "cubicle";
    sandboxId: string;
    snapshot: string;
    ttlSeconds: number;
  }> => ctx.runAction(internal.devices.node.startSession, args),
});

export const heartbeat = internalAction({
  platforms: true,
  description: "Extend the active idle TTL for your running 10-device sandbox.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: v.object({ ok: v.boolean(), ttlSeconds: v.number() }),
  handler: async (ctx, args): Promise<{ ok: boolean; ttlSeconds: number }> =>
    ctx.runAction(internal.devices.node.heartbeatSession, args),
});

export const stop = internalAction({
  platforms: true,
  description:
    "Stop or pause your 10-device sandbox to pause compute billing. Refuses while active tunnels or a cloud agent run are connected unless force is true.",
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
