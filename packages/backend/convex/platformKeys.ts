import { createPlatforms } from "@disposabl/kit/server/lib/platforms.js";
import project from "../../../disposabl.json";
import modules from "../platforms.generated";
import { components } from "./_generated/api";
import { env } from "./_generated/server";

const platforms = createPlatforms(components.mcp, modules, {
  name: project.name,
  version: "0.1.0",
  consentUrl: new URL("/connect", env.CONVEX_SITE_URL).href,
});

export const { registerRoutes } = platforms;
export const { createApiKey, listConnections, revokeConnection, getAuthRequest, authorize } = platforms.api;
