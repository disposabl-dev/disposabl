import { desktopAuth } from "@disposabl/kit/server/auth/desktop";
import { checkProvider, setupAuth } from "@disposabl/kit/server/auth/setup";
import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";

export { createUser } from "@disposabl/kit/server/auth/setup";
export { expireDesktop } from "@disposabl/kit/server/auth/desktop";
export const onSignIn = checkProvider(env);
export const {
  providers, account, signOut, refreshSession, isAuthenticated,
  signUpWithUsernamePassword, signInWithUsernamePassword, changePassword,
  startSignInWithGoogle, completeSignInWithGoogle, startSignInWithApple, completeSignInWithApple,
} = setupAuth(components, internal.auth, env);
export const { startDesktop, desktopStatus, approveDesktop, takeDesktop } = desktopAuth(internal.auth.expireDesktop);
