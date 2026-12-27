import {
  createPlatforms,
  DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS,
} from "@disposabl/kit/server/lib/platforms.js";
import { v } from "convex/values";
import project from "../../../disposabl.json";
import modules from "../platforms.generated";
import { components, internal } from "./_generated/api";
import { env, internalAction, internalMutation } from "./_generated/server";

const publicOrigin = env.DISPOSABL_SITE_URL?.trim() || env.CONVEX_SITE_URL;
const platforms = createPlatforms(components.mcp, modules, {
  name: project.name,
  version: "0.1.0",
  siteUrl: publicOrigin,
  consentUrl: new URL("/connect", publicOrigin).href,
  clientMetadataDocumentHosts: [...DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS],
  hosting: components.staticHosting,
});

export const { registerRoutes } = platforms;
export const { createApiKey, listConnections, revokeConnection, getAuthRequest, authorize } =
  platforms.api;
export const { createApiKeyForUser } = platforms.internalApi;

const SANDBOX_KEY = "Disposabl sandbox (managed)";
export const revokeSandboxKey = internalMutation({
  args: { userId: v.id("users"), grantId: v.optional(v.string()) },
  handler: async (ctx, { userId, grantId }) => {
    if (grantId !== undefined) {
      await ctx.runMutation(components.mcp.grants.revoke, { userId, grantId });
      return 1;
    }
    return platforms.revokeUserApiKeysByName(ctx, { userId, name: SANDBOX_KEY });
  },
});

export const issueSandboxKey = internalAction({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<{ id: string; apiKey: string; origin: string }> => {
    await ctx.runMutation(internal.platformKeys.revokeSandboxKey, { userId });
    const { id, apiKey } = await ctx.runAction(internal.platformKeys.createApiKeyForUser, {
      userId,
      name: SANDBOX_KEY,
    });
    return { id, apiKey, origin: new URL(publicOrigin).origin };
  },
});
