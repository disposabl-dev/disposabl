import { z } from "zod/mini";
import { env } from "../_generated/server";
import { ensure } from "./errors";

export const positiveId = z.int().check(z.positive());
export const providers = { github: "GitHub", convex: "Convex" } as const;
export type Provider = keyof typeof providers;
export const callbackPath = (provider: Provider) => `/webhooks/connections/${provider}`;

export function credentials(provider: Provider) {
  const [client_id, client_secret] =
    provider === "github"
      ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET]
      : [env.CONVEX_OAUTH_CLIENT_ID, env.CONVEX_OAUTH_CLIENT_SECRET];
  ensure(client_id && client_secret, `${providers[provider]} connections are not configured.`, 503);
  const redirect_uri = new URL(callbackPath(provider), env.CONVEX_SITE_URL).href;
  return { client_id, client_secret, redirect_uri };
}
