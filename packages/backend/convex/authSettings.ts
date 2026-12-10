import { env } from "./_generated/server";

/**
 * Whether username/password authentication is enabled on this deployment.
 *
 * Controlled by the DISPOSABL_AUTHENTICATION environment variable on the
 * Convex deployment: exactly "true" enables auth, anything else (including
 * unset, the default) disables it. See docs/authentication.md.
 *
 * This replaces the disposabl repo's disposabl.json `features.authentication`
 * selection (packages/disposabl-kit/server/platform.ts) for now; when this
 * repo grows a disposabl.json, this helper is the one place to switch over.
 */
export const authenticationEnabled = () =>
  env.DISPOSABL_AUTHENTICATION === "true";

/** Message thrown by the sign-in mutations while auth is disabled. The
 * client folds thrown errors into a generic failure, so the app also checks
 * for this text to tell the user authentication is off on the deployment. */
export const AUTH_DISABLED_MESSAGE =
  "Authentication is not enabled on this deployment (set DISPOSABL_AUTHENTICATION=true).";
