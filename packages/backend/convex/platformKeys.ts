import { createPlatforms, DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS } from "@disposabl/kit/server/lib/platforms.js";
import { v } from "convex/values";
import project from "../../../disposabl.json";
import modules from "../platforms.generated";
import { components, internal } from "./_generated/api";
import { env, internalAction, internalMutation } from "./_generated/server";

const SANDBOX_KEY_NAME = "Sandbox (managed)";
const LEGACY_SANDBOX_KEY_NAME = "Boat sandbox (managed)";
const publicOrigin = env.PUBLISHING_WEBHOOK_ORIGIN?.trim() || env.CONVEX_SITE_URL;
const platforms = createPlatforms(components.mcp, modules, {
  name: project.name,
  version: "0.1.0",
  siteUrl: publicOrigin,
  consentUrl: new URL("/connect", publicOrigin).href,
  clientMetadataDocumentHosts: [...DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS],
  hosting: components.staticHosting,
});

export const { registerRoutes } = platforms;
export const { createApiKey, listConnections, revokeConnection, getAuthRequest, authorize } = platforms.api;
export const { createApiKeyForUser } = platforms.internalApi;

export const issueSandboxApiKey = internalAction({
  args: { userId: v.id("users") },
  returns: v.object({ id: v.string(), apiKey: v.string(), origin: v.string() }),
  handler: async (ctx, { userId }): Promise<{ id: string; apiKey: string; origin: string }> => {
    await platforms.revokeUserApiKeysByName(ctx, { userId, name: SANDBOX_KEY_NAME });
    await platforms.revokeUserApiKeysByName(ctx, { userId, name: LEGACY_SANDBOX_KEY_NAME });
    const { id, apiKey }: { id: string; apiKey: string } = await ctx.runAction(
      internal.platformKeys.createApiKeyForUser,
      {
        userId,
        name: SANDBOX_KEY_NAME,
      },
    );
    return { id, apiKey, origin: new URL(publicOrigin).origin };
  },
});

export const revokeSandboxApiKeys = internalMutation({
  args: { userId: v.id("users") },
  returns: v.number(),
  handler: async (ctx, { userId }) =>
    (await platforms.revokeUserApiKeysByName(ctx, { userId, name: SANDBOX_KEY_NAME })) +
    (await platforms.revokeUserApiKeysByName(ctx, { userId, name: LEGACY_SANDBOX_KEY_NAME })),
});
