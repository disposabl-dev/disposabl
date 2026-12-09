import { components, internal } from "./_generated/api";
import { mutation } from "./_generated/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { v } from "convex/values";
import { AUTH_DISABLED_MESSAGE, authenticationEnabled } from "./authSettings";

// Session lifetimes (mirrors the disposabl repo): short-lived access tokens,
// a refresh token that survives a week away, and a hard 30-day cap after
// which the user signs in again.
const ACCESS_TOKEN_TTL_SECONDS = 60;
const REFRESH_INACTIVITY_TIMEOUT_SECONDS = 7 * 86_400;
const SESSION_MAX_LIFETIME_SECONDS = 30 * 86_400;

const auth = setupConvexAuth({
  component: components.auth,
  accessTokenTtlSeconds: ACCESS_TOKEN_TTL_SECONDS,
  refreshInactivityTimeoutSeconds: REFRESH_INACTIVITY_TIMEOUT_SECONDS,
  sessionMaxLifetimeSeconds: SESSION_MAX_LIFETIME_SECONDS,
});

// While DISPOSABL_AUTHENTICATION is not "true", the session mutations are
// inert stubs with the same shapes as the real ones, so a client built with
// auth on cannot create or refresh a session against a deployment that has
// auth off. Toggling the env var never touches stored users or sessions in
// the auth components, so re-enabling picks up where things left off.
export const refreshSession: typeof auth.refreshSession = authenticationEnabled()
  ? auth.refreshSession
  : mutation({
      args: { refreshToken: v.string() },
      returns: v.union(
        v.object({
          kind: v.literal("rotated"),
          tokens: v.object({
            accessToken: v.string(),
            refreshToken: v.string(),
            refreshTokenExpiresAt: v.number(),
            userId: v.string(),
          }),
        }),
        v.object({ kind: v.literal("noSession") }),
      ),
      handler: async () => ({ kind: "noSession" as const }),
    });

export const signOut: typeof auth.signOut = authenticationEnabled()
  ? auth.signOut
  : mutation({
      args: { refreshToken: v.string() },
      returns: v.null(),
      handler: async () => null,
    });

// Safe to always export: it only reports whether the caller's token maps to
// a live session, and the app only subscribes to it when auth is enabled.
export const { isAuthenticated } = auth;

const password = setupUsernamePassword(auth, {
  component: components.authPassword,
  usernameComponent: components.authUsername,
}).attachUserCallbacks({ createUser: internal.users.createUser });

const credentialsArgs = { username: v.string(), password: v.string() };

export const signInWithUsernamePassword: typeof password.signInWithUsernamePassword =
  authenticationEnabled()
    ? password.signInWithUsernamePassword
    : mutation({
        args: credentialsArgs,
        handler: async () => {
          throw new Error(AUTH_DISABLED_MESSAGE);
        },
      });

export const signUpWithUsernamePassword: typeof password.signUpWithUsernamePassword =
  authenticationEnabled()
    ? password.signUpWithUsernamePassword
    : mutation({
        args: credentialsArgs,
        handler: async () => {
          throw new Error(AUTH_DISABLED_MESSAGE);
        },
      });
