import auth from "@disposabl/kit/server/auth/config";
import type { AuthConfig } from "convex/server";
import { env } from "./_generated/server";
import { GITHUB_ACTIONS_ISSUER } from "./constants";

export default {
  providers: [
    ...auth.providers,
    {
      type: "customJwt",
      issuer: GITHUB_ACTIONS_ISSUER,
      applicationID: env.CONVEX_CLOUD_URL,
      jwks: `${GITHUB_ACTIONS_ISSUER}/.well-known/jwks`,
      algorithm: "RS256",
    },
  ],
} satisfies AuthConfig;
