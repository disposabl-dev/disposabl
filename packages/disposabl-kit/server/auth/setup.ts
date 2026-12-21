import { setupConvexAuth, getAuthUserId } from "@convex-dev/auth/server";
import { setupEmailPassword } from "@convex-dev/auth/methods/email-password/server";
import { setupGoogle, vGoogleProfile } from "@convex-dev/auth/methods/google/server";
import { setupApple, vAppleProfile } from "@convex-dev/auth/methods/apple/server";
import {
  internalMutationGeneric,
  mutationGeneric,
  queryGeneric,
  type ApiFromModules,
  type FunctionReference,
  type RegisteredMutation,
  type RegisteredQuery,
} from "convex/server";
import { ConvexError, type PropertyValidators, v } from "convex/values";
import { authenticationEnabled } from "../../features";
import { emailSenderSettings, providerLabel, providerSettings } from "./providers";

type EmailPasswordOptions = Parameters<typeof setupEmailPassword>[1];

type Components = {
  auth: Parameters<typeof setupConvexAuth>[0]["component"];
  authEmail: EmailPasswordOptions["component"];
  authPassword: EmailPasswordOptions["passwordComponent"];
  resend: { lib: { sendEmail: EmailPasswordOptions["emailSender"]["sendEmail"] } };
  authGoogle: Parameters<typeof setupGoogle>[1]["component"];
  authApple: Parameters<typeof setupApple>[1]["component"];
  authUsername?: {
    public: {
      getUsername: FunctionReference<"query", "internal", { userId: string }, string | null>;
    };
  };
};

const method = v.union(
  v.object({ name: v.literal("emailPassword"), profile: v.object({}) }),
  v.object({ name: v.literal("usernamePassword"), profile: v.object({}) }),
  v.object({ name: v.literal("google"), profile: vGoogleProfile }),
  v.object({ name: v.literal("apple"), profile: vAppleProfile }),
);

export const createUser = internalMutationGeneric({
  args: { method },
  returns: v.id("users"),
  handler: async (ctx, { method }) => {
    if (method.name === "emailPassword" || method.name === "usernamePassword") {
      return ctx.db.insert("users", {});
    }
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
      const isPassword = method.name === "emailPassword" || method.name === "usernamePassword";
      if (!settings.enabled || (!isPassword && !settings[method.name])) {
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
  enabled = authenticationEnabled,
  errorMessage = "This sign-in method is unavailable.",
): RegisteredMutation<"public", A, R> {
  if (enabled) return fn;
  return mutationGeneric({
    args,
    returns: v.null(),
    handler: () => {
      throw new ConvexError(errorMessage);
    },
  });
}

function gateQuery<A extends Record<string, unknown>, R>(
  fn: RegisteredQuery<"public", A, R>,
  args: PropertyValidators,
  enabled = authenticationEnabled,
): RegisteredQuery<"public", A, R> {
  if (enabled) return fn;
  return queryGeneric({
    args,
    returns: v.object({
      success: v.literal(false),
      userError: v.object({ error: v.literal("INVALID_CHALLENGE") }),
    }),
    handler: async () => ({
      success: false as const,
      userError: { error: "INVALID_CHALLENGE" as const },
    }),
  });
}

export function setupAuth(
  components: Components,
  callbacks: ApiFromModules<{
    auth: { createUser: typeof createUser; onSignIn: ReturnType<typeof checkProvider> };
  }>["auth"],
  env: Parameters<typeof providerSettings>[0],
) {
  const credentials = { email: v.string(), password: v.string() };
  const linkArgs = { emailCode: v.string(), browserSecret: v.string() };
  const settings = providerSettings(env);
  const { google, apple, email: emailConfigured, site } = settings;
  const sender = emailSenderSettings(env, site);
  const auth = setupConvexAuth({ component: components.auth, accessTokenTtlSeconds: 1800 });
  const emailPassword = setupEmailPassword(auth, {
    component: components.authEmail,
    passwordComponent: components.authPassword,
    emailSender: {
      kind: "resend",
      sendEmail: components.resend.lib.sendEmail,
      apiKey: sender.apiKey,
      from: sender.from,
    },
    urls: {
      signUp: `${site}/validate-email`,
      changeEmail: `${site}/confirm-email-change`,
      recovery: `${site}/reset-password`,
    },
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
      email: v.boolean(),
      site: v.string(),
      mobileReturn: v.string(),
    }),
    handler: () => settings,
  });

  const account = queryGeneric({
    args: {},
    returns: v.union(
      v.null(),
      v.object({
        label: v.string(),
        email: v.union(v.null(), v.string()),
        hasPassword: v.boolean(),
      }),
    ),
    handler: async (ctx) => {
      const userId = authenticationEnabled ? await getAuthUserId(ctx) : null;
      if (!userId) return null;
      const user = await ctx.db.get("users", userId);
      if (!user) return null;
      const email = user.provider
        ? null
        : await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
      const legacyUsername =
        !email && !user.provider && components.authUsername
          ? await ctx.runQuery(components.authUsername.public.getUsername, { userId })
          : null;
      return {
        email: email ?? user.verifiedEmail ?? null,
        hasPassword: !user.provider,
        label: email ?? legacyUsername ?? user.verifiedEmail ?? providerLabel(user.provider),
      };
    },
  });

  const emailUnavailable = "Email delivery is unavailable right now. Please try again later.";
  const canSendEmail = authenticationEnabled && emailConfigured;

  return {
    providers,
    account,
    signOut: auth.signOut,
    refreshSession: gate(auth.refreshSession, { refreshToken: v.string() }),
    isAuthenticated: authenticationEnabled
      ? auth.isAuthenticated
      : queryGeneric({ args: {}, returns: v.boolean(), handler: async () => false }),
    signUpWithEmailPassword: gate(
      emailPassword.signUpWithEmailPassword,
      credentials,
      canSendEmail,
      emailUnavailable,
    ),
    completeSignUpWithEmailPassword: gate(emailPassword.completeSignUpWithEmailPassword, linkArgs),
    signInWithEmailPassword: gate(emailPassword.signInWithEmailPassword, credentials),
    changePassword: gate(emailPassword.changePassword, {
      currentPassword: v.string(),
      newPassword: v.string(),
      signOutOtherSessions: v.optional(v.boolean()),
    }),
    startChangeEmail: gate(
      emailPassword.startChangeEmail,
      { newEmail: v.string(), currentPassword: v.string() },
      canSendEmail,
      emailUnavailable,
    ),
    completeChangeEmail: gate(emailPassword.completeChangeEmail, linkArgs),
    startPasswordRecovery: gate(
      emailPassword.startPasswordRecovery,
      { email: v.string() },
      canSendEmail,
      emailUnavailable,
    ),
    checkPasswordRecovery: gateQuery(emailPassword.checkPasswordRecovery, linkArgs),
    completePasswordRecovery: gate(emailPassword.completePasswordRecovery, {
      ...linkArgs,
      newPassword: v.string(),
    }),
    ...googleAuth,
    ...appleAuth,
  };
}
