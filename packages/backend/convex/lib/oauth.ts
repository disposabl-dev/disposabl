import { ConvexError } from "convex/values";
import { z } from "zod";
import { env } from "../_generated/server";

export const positiveId = z.int().positive();
export const providers = { github: "GitHub", convex: "Convex" } as const;
export type Provider = keyof typeof providers;
export const callbackPath = (provider: Provider) => `/webhooks/connections/${provider}`;

export class ConnectionError extends ConvexError<string> {
  constructor(
    message: string,
    readonly status = 403,
  ) {
    super(message);
  }
}

export function ensure(value: unknown, message: string, status?: number): asserts value {
  if (!value) throw new ConnectionError(message, status);
}

export function credentials(provider: Provider) {
  const [clientId, clientSecret] =
    provider === "github"
      ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET]
      : [env.CONVEX_OAUTH_CLIENT_ID, env.CONVEX_OAUTH_CLIENT_SECRET];
  ensure(clientId && clientSecret, `${providers[provider]} connections are not configured.`, 503);
  return { clientId, clientSecret, redirectUrl: new URL(callbackPath(provider), env.CONVEX_SITE_URL).href };
}
