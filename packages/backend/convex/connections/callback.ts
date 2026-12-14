import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyTeam } from "../lib/convex";
import { githubAuthorizationUrl, verifyInstallation } from "../lib/github";
import { ConnectionError, ensure, providers, type Provider } from "../lib/oauth";
import { hashState } from "./flows";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const text = (message: string, status = 200) => new Response(message, { status, headers });

function parseCallback(url: string, provider: Provider) {
  const { origin, searchParams } = new URL(url);
  const keys = [...searchParams.keys()];
  const invalid = "Invalid connection link.";
  ensure(origin === new URL(env.CONVEX_SITE_URL).origin, invalid, 400);
  ensure(keys.length === new Set(keys).size, invalid, 400);
  ensure(!searchParams.has("error"), `${providers[provider]} authorization was cancelled or denied.`);
  const { code, state, installation_id, setup_action } = Object.fromEntries(searchParams);
  const match = /^([\da-f-]{36})(?:\.([1-9]\d{0,15}))?$/.exec(state);
  ensure(match, invalid, 400);
  ensure(!match[2] || installation_id === undefined, invalid, 400);
  const id = installation_id ?? match[2];
  ensure(id === undefined || provider === "github", invalid, 400);
  ensure(id === undefined || (/^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(+id)), invalid, 400);
  ensure(
    provider !== "github" || setup_action !== "request",
    "Ask a GitHub organization owner to approve the installation.",
  );
  return { code, state: match[1], id, setup: setup_action };
}

function failure(error: unknown, name: string) {
  if (error instanceof ConnectionError) return text(error.data, error.status);
  if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
  return text(`Couldn’t connect to ${name}. Please try again.`, 502);
}

export function callback(provider: Provider) {
  const name = providers[provider];
  return httpAction(async (ctx, request) => {
    try {
      const { code, state, id, setup } = parseCallback(request.url, provider);
      if (id && !code && setup === "update") {
        const Location = githubAuthorizationUrl(`${state}.${id}`);
        return new Response(null, { status: 302, headers: { ...headers, Location } });
      }
      ensure(code && code.length <= 512, `Invalid ${name} authorization code.`, 400);
      const stateHash = await hashState(state);
      const { flowId, userId } = await ctx.runMutation(internal.connections.flows.claim, {
        provider,
        stateHash,
      });
      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, id) }
          : { convex: await verifyTeam(code, userId) };
      await ctx.runMutation(internal.connections.flows.save, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (error) {
      return failure(error, name);
    }
  });
}
