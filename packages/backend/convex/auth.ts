import { components, internal } from "./_generated/api";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";

// Session lifetimes (mirrors the disposabl repo): short-lived access tokens,
// a refresh token that survives a week away, and a hard 30-day cap after
// which the user signs in again.
const ACCESS_TOKEN_TTL_SECONDS = 60;
const REFRESH_INACTIVITY_TIMEOUT_SECONDS = 7 * 86_400;
const SESSION_MAX_LIFETIME_SECONDS = 30 * 86_400;

// Authentication is mandatory: there is no deployment mode without it.
const auth = setupConvexAuth({
  component: components.auth,
  accessTokenTtlSeconds: ACCESS_TOKEN_TTL_SECONDS,
  refreshInactivityTimeoutSeconds: REFRESH_INACTIVITY_TIMEOUT_SECONDS,
  sessionMaxLifetimeSeconds: SESSION_MAX_LIFETIME_SECONDS,
});

export const { refreshSession, signOut, isAuthenticated } = auth;

const password = setupUsernamePassword(auth, {
  component: components.authPassword,
  usernameComponent: components.authUsername,
}).attachUserCallbacks({ createUser: internal.users.createUser });

export const signInWithUsernamePassword =
  password.signInWithUsernamePassword;
export const signUpWithUsernamePassword =
  password.signUpWithUsernamePassword;
