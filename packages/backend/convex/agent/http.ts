import type { SandboxAuthorization } from "../../../disposabl-kit/server/rest";
import { reply } from "../../../disposabl-kit/server/requests";
import type { HttpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { httpAction, type ActionCtx } from "../_generated/server";

const connectionOperations = new Set([
  "connections/internal:status",
  "connections/github/internal:status",
  "connections/github/internal:connect",
  "connections/convex/internal:status",
  "connections/convex/internal:connect",
]);

async function session(ctx: ActionCtx, request: Request) {
  const token = request.headers.get("Authorization")?.match(/^Bearer (dsp_sandbox_[a-f0-9]{64})$/)?.[1];
  if (!token) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return ctx.runQuery(internal.agent.internal.getSandboxSession, { tokenHash, now: Date.now() });
}

export const authorizeSandbox: SandboxAuthorization = async (ctx, request) => {
  const sandbox = await session(ctx, request);
  if (!sandbox) return null;
  const { userId, turn } = sandbox;
  if (!turn) return { userId, allows: () => false };
  const { appSlug, threadId, messageId } = turn;
  return {
    userId,
    allows: (operation, args) => {
      if (connectionOperations.has(operation.id)) return true;
      if (operation.id === "apps/internal:get") {
        if (!appSlug) return false;
        if (typeof args.appId !== "string") return args.appSlug === appSlug;
        return ctx.runQuery(internal.apps.internal.get, { userId, appSlug }).then(app => app?.appId === args.appId);
      }
      if (operation.id === "previews/internal:get" && appSlug) {
        return ctx.runQuery(internal.previews.internal.get, {
          userId,
          previewSlug: typeof args.previewSlug === "string" ? args.previewSlug : undefined,
          previewId: typeof args.previewId === "string" ? args.previewId as Id<"previews"> : undefined,
        }).then(preview => preview?.appSlug === appSlug);
      }
      if (typeof args.appSlug !== "string") return false;
      if (operation.id !== "apps/internal:create") return false;
      return ctx.runMutation(internal.agent.internal.claimApp, { userId, messageId, appSlug: args.appSlug });
    },
    onSuccess: async (operation, args) => {
      if (operation.id === "apps/internal:create" && typeof args.appSlug === "string") {
        await ctx.runMutation(internal.agent.internal.linkApp, { userId, appSlug: args.appSlug, threadId });
      }
    },
  };
};

function workspaceCredential(provider: "github" | "convex") {
  return httpAction(async (ctx, request) => {
    const sandbox = await session(ctx, request);
    if (!sandbox) return reply({ error: "Sandbox session expired." }, 401);
    if (!sandbox.turn) return reply({ error: "No active Disposabl turn." }, 403);
    const { userId, turn: { appSlug, messageId } } = sandbox;
    try {
      const action = internal.agent.actions.credentials;
      if (provider === "github") return reply(await ctx.runAction(action.github, { userId, appSlug }));
      if (!appSlug) return reply({ error: "Create an app before requesting workspace access." }, 409);
      return reply(await ctx.runAction(action.convex, { userId, appSlug, messageId }));
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") return reply({ error: error.data }, 400);
      return reply({ error: "Workspace access is unavailable. Check the app's connection." }, 502);
    }
  });
}

const workspaceDevice = httpAction(async (ctx, request) => {
  const sandbox = await session(ctx, request);
  if (!sandbox) return reply({ error: "Sandbox session expired." }, 401);
  if (!sandbox.turn) return reply({ error: "No active Disposabl turn." }, 403);
  const { userId, turn: { messageId } } = sandbox;
  const turn = await ctx.runQuery(internal.agent.internal.getTurn, { userId, messageId });
  if (!turn?.pairedBoat || turn.cancelled || turn.deadline <= Date.now()) {
    return reply({ error: "Device access is unavailable for this turn." }, 403);
  }
  try {
    if (Number(request.headers.get("Content-Length")) > 64_000) return reply({ error: "Device request is too large." }, 413);
    const bodyText = await request.text();
    if (bodyText.length > 64_000) return reply({ error: "Device request is too large." }, 413);
    const body = JSON.parse(bodyText);
    if (!body || !["status", "command", "upload"].includes(body.action) ||
        (body.action === "command" && (!["android", "iphone-duo"].includes(body.platform) ||
          !Array.isArray(body.args) || body.args.length > 40 ||
          body.args.some((arg: unknown) => typeof arg !== "string" || arg.length > 4096))) ||
        (body.action === "upload" && !["apk", "ipa", "tar.gz"].includes(body.extension))) {
      return reply({ error: "Invalid device request." }, 400);
    }
    return reply(await ctx.runAction(internal.boat.agentPair.relay, {
      userId, messageId, action: body.action,
      ...(body.action === "command" ? { platform: body.platform, args: body.args } : {}),
      ...(body.action === "upload" ? { extension: body.extension } : {}),
    }));
  } catch (error) {
    if (error instanceof SyntaxError) return reply({ error: "Invalid device request." }, 400);
    console.error("Device action failed", { messageId, name: error instanceof Error ? error.name : "DeviceError" });
    return reply({ error: "The device request failed. Retry the command or send a new message." }, 502);
  }
});

export function registerSandboxRoutes(http: HttpRouter) {
  http.route({ path: "/api/sandbox/device", method: "POST", handler: workspaceDevice });
  for (const provider of ["github", "convex"] as const) {
    http.route({ path: `/api/sandbox/${provider}`, method: "POST", handler: workspaceCredential(provider) });
  }
}
