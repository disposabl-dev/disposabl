import { desktopAuth } from "@disposabl/kit/server/auth/desktop";
import { checkProvider, setupAuth } from "@disposabl/kit/server/auth/setup";
import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";
import { mutation, query } from "./functions";
import { desktopRequest } from "./machines";

export { createUser } from "@disposabl/kit/server/auth/setup";
export const onSignIn = checkProvider(env);
export const {
  providers,
  account,
  signOut,
  refreshSession,
  isAuthenticated,
  signUpWithEmailPassword,
  completeSignUpWithEmailPassword,
  signInWithEmailPassword,
  changePassword,
  startChangeEmail,
  completeChangeEmail,
  startPasswordRecovery,
  checkPasswordRecovery,
  completePasswordRecovery,
  startSignInWithGoogle,
  completeSignInWithGoogle,
  startSignInWithApple,
  completeSignInWithApple,
} = setupAuth(components, internal.auth, env);
export const { startDesktop, desktopStatus, approveDesktop, takeDesktop } = desktopAuth(
  desktopRequest,
  { mutation, query },
);
