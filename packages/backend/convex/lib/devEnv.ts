import { isLocalCanvasSite, isNonProdCanvasSite } from "@disposabl/kit/server/auth/setup";
import { env } from "../_generated/server";

/**
 * Fail-closed check matching `@disposabl/kit`'s `mintCanvasSession` guard:
 * returns true only on localhost or dev `.convex.site` deployments where
 * `DISPOSABL_ENV=development` is explicitly configured (never prod/staging).
 */
export function isDevDeployment(): boolean {
  const disposablEnv = env.DISPOSABL_ENV?.trim().toLowerCase();
  if (disposablEnv && disposablEnv !== "development") return false;
  const configuredSite = env.DISPOSABL_SITE_URL?.trim();
  if (configuredSite && !isNonProdCanvasSite(configuredSite)) return false;
  if (!isNonProdCanvasSite(env.CONVEX_SITE_URL)) return false;
  return isLocalCanvasSite(env.CONVEX_SITE_URL) || disposablEnv === "development";
}
