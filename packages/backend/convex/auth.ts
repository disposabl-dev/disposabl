import { desktopAuth } from "@disposabl/kit/server/auth/desktop";
import { checkProvider, setupEmailPasswordAuth } from "@disposabl/kit/server/auth/setup";
import { authenticationEnabled, project } from "@disposabl/legacy-ui/features";
import { components, internal } from "./_generated/api";
import { env } from "./_generated/server";
import { mutation, query } from "./functions";
import { desktopRequest } from "./machines";

export { createUser } from "@disposabl/kit/server/auth/setup";
export const onSignIn = checkProvider(env, { enabled: authenticationEnabled });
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
} = setupEmailPasswordAuth(components, internal.auth, env, {
  enabled: authenticationEnabled,
  appName: project.name,
  fallbackDomain: "disposabl.dev",
});
export const { startDesktop, desktopStatus, approveDesktop, takeDesktop } = desktopAuth(
  desktopRequest,
  { mutation, query },
);
