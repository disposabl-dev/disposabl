import { desktopAuth } from "@disposabl/kit/server/auth/desktop";
import { setupAuth, checkProvider } from "@disposabl/kit/server/auth/setup";
import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";

export { createUser } from "@disposabl/kit/server/auth/setup";
export const onSignIn = checkProvider(env);
export const {
  providers,
  account,
  signOut,
  refreshSession,
  isAuthenticated,
  signUpWithUsernamePassword,
  signInWithUsernamePassword,
  changePassword,
  startSignInWithGoogle,
  completeSignInWithGoogle,
  startSignInWithApple,
  completeSignInWithApple,
} = setupAuth(components, internal.auth, env);

export { expireDesktop } from "@disposabl/kit/server/auth/desktop";
export const { startDesktop, desktopStatus, approveDesktop, takeDesktop } = desktopAuth(
  internal.auth.expireDesktop,
);
