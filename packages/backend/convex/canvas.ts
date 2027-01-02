import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { type Infer, v } from "convex/values";
import { action, query } from "./_generated/server";
import {
  getStudioCanvasSession,
  heartbeatCanvasSandbox,
  startCanvasSandbox,
  statusCanvasSandbox,
  stopCanvasSandbox,
} from "./agent/sandboxCore";
import { platform } from "./functions";
import { isDevDeployment } from "./lib/devEnv";

const userArgs = { userId: v.id("users") },
  providerV = v.union(v.literal("boat"), v.literal("cubicle"));
const startReturns = v.object({
  canvasUrl: v.string(),
  browserUrl: v.optional(v.string()),
  previewToken: v.optional(v.string()),
  authMode: v.union(v.literal("boat_cookie"), v.literal("cubicle_token")),
  provider: providerV,
  sandboxId: v.string(),
  snapshot: v.string(),
  ttlSeconds: v.number(),
});
const statusReturns = v.object({
  running: v.boolean(),
  canvasReady: v.boolean(),
  state: v.string(),
  provider: providerV,
  sandboxId: v.optional(v.string()),
  activeAgent: v.boolean(),
  tunnels: v.array(v.number()),
  slots: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      platform: v.string(),
      status: v.string(),
      appLabel: v.union(v.string(), v.null()),
      posture: v.union(v.string(), v.null()),
    }),
  ),
  canvasUrl: v.optional(v.string()),
  browserUrl: v.optional(v.string()),
  previewToken: v.optional(v.string()),
  authMode: v.optional(v.union(v.literal("boat_cookie"), v.literal("cubicle_token"))),
});
const heartbeatReturns = v.object({ ok: v.boolean(), ttlSeconds: v.number() });
const stopReturns = v.object({
  ok: v.boolean(),
  stopped: v.boolean(),
  disconnected: v.optional(v.boolean()),
  port: v.optional(v.number()),
  clearedSlots: v.optional(v.array(v.string())),
  reason: v.optional(v.string()),
  activeTunnels: v.optional(v.array(v.number())),
  activeAgent: v.optional(v.boolean()),
});

const studioSessionReturns = v.object({
  running: v.boolean(),
  boardReady: v.boolean(),
  boardStarting: v.boolean(),
  studioUrl: v.union(v.string(), v.null()),
  appId: v.union(v.string(), v.null()),
  state: v.string(),
  provider: providerV,
});

export const devPreviewEnabled = query({
  args: {},
  returns: v.boolean(),
  handler: async () => isDevDeployment(),
});

export const getStudioSession = action({
  args: {
    appSlug: v.optional(v.string()),
    repoName: v.optional(v.string()),
    passiveOnly: v.optional(v.boolean()),
  },
  returns: studioSessionReturns,
  handler: async (
    ctx,
    { appSlug, repoName, passiveOnly },
  ): Promise<Infer<typeof studioSessionReturns>> =>
    getStudioCanvasSession(ctx, await requireUserId(ctx), { appSlug, repoName, passiveOnly }),
});

export const start = platform.internalAction({
  platforms: true,
  description:
    "Start or resume your Disposabl Canvas mobile simulator sandbox and return its private hosted URL.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: startReturns,
  handler: (ctx, { userId, ttlSeconds }): Promise<Infer<typeof startReturns>> =>
    startCanvasSandbox(ctx, userId, ttlSeconds),
});
export const status = platform.internalAction({
  platforms: true,
  description: "Inspect your Disposabl Canvas sandbox status without starting a stopped sandbox.",
  args: userArgs,
  returns: statusReturns,
  handler: (ctx, { userId }): Promise<Infer<typeof statusReturns>> =>
    statusCanvasSandbox(ctx, userId),
});
export const heartbeat = platform.internalAction({
  platforms: true,
  description: "Extend the active idle TTL for your running Disposabl Canvas sandbox.",
  args: { ...userArgs, ttlSeconds: v.optional(v.number()) },
  returns: heartbeatReturns,
  handler: (ctx, { userId, ttlSeconds }): Promise<Infer<typeof heartbeatReturns>> =>
    heartbeatCanvasSandbox(ctx, userId, ttlSeconds),
});
export const stop = platform.internalAction({
  platforms: true,
  description:
    "Stop or pause your Disposabl Canvas sandbox, or disconnect one reverse tunnel when port is provided.",
  args: {
    ...userArgs,
    force: v.optional(v.boolean()),
    port: v.optional(v.number()),
    keepSlots: v.optional(v.boolean()),
  },
  returns: stopReturns,
  handler: (ctx, { userId, force, port, keepSlots }): Promise<Infer<typeof stopReturns>> =>
    stopCanvasSandbox(ctx, userId, { force, port, keepSlots }),
});
