"use node";

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { heartbeatDeviceSandbox, startDeviceSandbox, stopDeviceSandbox } from "../v2/agent/sandbox";

const DEFAULT_TTL_SECONDS = 1800;

export const startSession = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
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
  handler: async (ctx, { userId, ttlSeconds: rawTtl }) => {
    const ttlSeconds = Math.max(300, Math.min(7200, Math.floor(rawTtl ?? DEFAULT_TTL_SECONDS)));
    return await startDeviceSandbox(ctx, userId, ttlSeconds);
  },
});

export const heartbeatSession = internalAction({
  args: { userId: v.id("users"), ttlSeconds: v.optional(v.number()) },
  returns: v.object({ ok: v.boolean(), ttlSeconds: v.number() }),
  handler: async (ctx, { userId, ttlSeconds: rawTtl }) => {
    const ttlSeconds = Math.max(300, Math.min(7200, Math.floor(rawTtl ?? DEFAULT_TTL_SECONDS)));
    return await heartbeatDeviceSandbox(ctx, userId, ttlSeconds);
  },
});

export type StopSessionResult = {
  ok: boolean;
  stopped: boolean;
  reason?: string;
  activeTunnels?: number[];
  activeAgent?: boolean;
};

export const stopSession = internalAction({
  args: { userId: v.id("users"), force: v.optional(v.boolean()) },
  returns: v.object({
    ok: v.boolean(),
    stopped: v.boolean(),
    reason: v.optional(v.string()),
    activeTunnels: v.optional(v.array(v.number())),
    activeAgent: v.optional(v.boolean()),
  }),
  handler: async (ctx, { userId, force }): Promise<StopSessionResult> => stopDeviceSandbox(ctx, userId, force),
});
