import { setupConvexAuth, getAuthUserId } from "@convex-dev/auth/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { setupApple, vAppleProfile } from "@convex-dev/auth/methods/apple/server";
import {
  internalMutationGeneric,
  mutationGeneric,
  queryGeneric,
  type ApiFromModules,
  type RegisteredMutation,
} from "convex/server";
import { ConvexError, type PropertyValidators, v } from "convex/values";
import { authenticationEnabled } from "../../features";
import { providerLabel, providerSettings } from "./providers";

type Components = {
  auth: Parameters<typeof setupConvexAuth>[0]["component"];
  authUsername: Parameters<typeof setupUsernamePassword>[1]["usernameComponent"];
  authPassword: Parameters<typeof setupUsernamePassword>[1]["component"];
  authGoogle: Parameters<typeof setupGoogle>[1]["component"];
  authApple: Parameters<typeof setupApple>[1]["component"];
};

const method = v.union(
  v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  v.object({ name: v.literal("google"), profile: vGoogleProfile }),
  v.object({ name: v.literal("apple"), profile: vAppleProfile }),
);

export const createUser = internalMutationGeneric({
  args: { method },
  returns: v.id("users"),
  handler: async (ctx, { method }) => {
    if (method.name === "usernamePassword") return ctx.db.insert("users", {});
    // Never merge identities by email. Keep a display label for consent.
    const { email, emailVerified } = method.profile;
    return ctx.db.insert("users", {
      provider: method.name,
      verifiedEmail: emailVerified ? email : undefined,
    });
  },
});

// Keep OAuth validators stable when deployment variables change. Refuse a
// ticket issued before a provider was disabled, including on first sign-up.
export function checkProvider(env: Parameters<typeof providerSettings>[0]) {
  return internalMutationGeneric({
    args: { method, userId: v.id("users") },
    returns: v.null(),
    handler: (_ctx, { method }) => {
      const settings = providerSettings(env);
      if (!settings.enabled || (method.name !== "usernamePassword" && !settings[method.name])) {
        throw new ConvexError("Sign-in is unavailable.");
      }
      return null;
    },
  });
}

// Keep the same exported API and component names across feature changes.
// A disabled endpoint rejects before invoking any credential/session operation.
function gate<A extends Record<string, unknown>, R>(
  fn: RegisteredMutation<"public", A, R>,
  args: PropertyValidators,
): RegisteredMutation<"public", A, R> {
  if (authenticationEnabled) return fn;
  return mutationGeneric({
    args,
    returns: v.null(),
    handler: () => {
      throw new ConvexError("This sign-in method is unavailable.");
    },
  });
}

export function setupAuth(
  components: Components,
  callbacks: ApiFromModules<{
    auth: { createUser: typeof createUser; onSignIn: ReturnType<typeof checkProvider> };
  }>["auth"],
  env: Parameters<typeof providerSettings>[0],
) {
  const credentials = { username: v.string(), password: v.string() };
  const settings = providerSettings(env);
  const { google, apple, site } = settings;
  const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 1800 });
  const password = setupUsernamePassword(auth, {
    component: components.authPassword,
    usernameComponent: components.authUsername,
  }).attachUserCallbacks(callbacks);
  // With no allowed origins the library declines all start requests.
  const googleAuth = setupGoogle(auth, {
    component: components.authGoogle,
    allowedRedirectOrigins: google ? [site] : [],
  }).attachUserCallbacks(callbacks);
  const appleAuth = setupApple(auth, {
    component: components.authApple,
    allowedRedirectOrigins: apple ? [site] : [],
  }).attachUserCallbacks(callbacks);

  const providers = queryGeneric({
    args: {},
    returns: v.object({
      enabled: v.boolean(),
      google: v.boolean(),
      apple: v.boolean(),
      site: v.string(),
      mobileReturn: v.string(),
    }),
    handler: () => settings,
  });
  const account = queryGeneric({
    args: {},
    returns: v.union(v.null(), v.object({ label: v.string(), username: v.union(v.null(), v.string()) })),
    handler: async (ctx) => {
      const userId = authenticationEnabled ? await getAuthUserId(ctx) : null;
      if (!userId) return null;
      const user = await ctx.db.get("users", userId);
      if (!user) return null;
      const username = user.provider
        ? null
        : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
      return { username, label: username ?? user.verifiedEmail ?? providerLabel(user.provider) };
    },
  });
  return {
    providers,
    account,
    signOut: auth.signOut,
    refreshSession: gate(auth.refreshSession, { refreshToken: v.string() }),
    isAuthenticated: authenticationEnabled
      ? auth.isAuthenticated
      : queryGeneric({ args: {}, returns: v.boolean(), handler: async () => false }),
    signUpWithUsernamePassword: gate(password.signUpWithUsernamePassword, credentials),
    signInWithUsernamePassword: gate(password.signInWithUsernamePassword, credentials),
    changePassword: gate(password.changePassword, {
      currentPassword: v.string(),
      newPassword: v.string(),
      signOutOtherSessions: v.optional(v.boolean()),
    }),
    ...googleAuth,
    ...appleAuth,
  };
}
