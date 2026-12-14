import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyTeam } from "../lib/convex";
import { githubAuthorizationUrl, verifyInstallation } from "../lib/github";
import { HttpError, ensure } from "../lib/errors";
import { providers, type Provider } from "../lib/oauth";
import { hashState } from "./flows";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const text = (message: string, status = 200) => new Response(message, { status, headers });

function parseCallback(url: string, provider: Provider) {
  const { origin, searchParams: params } = new URL(url);
  const keys = [...params.keys()];
  const invalid = "Invalid connection link.";
  ensure(origin === new URL(env.CONVEX_SITE_URL).origin, invalid, 400);
  ensure(keys.length === new Set(keys).size, invalid, 400);
  ensure(!params.has("error"), `${providers[provider]} authorization was cancelled or denied.`);
  const [state, selected, extra] = (params.get("state") ?? "").split(".");
  const installation = params.get("installation_id");
  const setup = params.get("setup_action");
  ensure(/^[\da-f-]{36}$/.test(state) && extra === undefined, invalid, 400);
  ensure(selected === undefined || installation === null, invalid, 400);
  const id = installation ?? selected;
  ensure(id === undefined || provider === "github", invalid, 400);
  ensure(id === undefined || (/^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(+id)), invalid, 400);
  ensure(provider !== "github" || setup !== "request", "Ask a GitHub owner to approve the installation.");
  return { code: params.get("code"), state, id, update: installation && setup === "update" };
}

function failure(error: unknown, name: string) {
  if (error instanceof HttpError) return text(error.data, error.status);
  if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
  return text(`Couldn’t connect to ${name}. Please try again.`, 502);
}

export function callback(provider: Provider) {
  const name = providers[provider];
  const { claim, save } = internal.connections.flows;
  return httpAction(async (ctx, request) => {
    try {
      const { code, state, id, update } = parseCallback(request.url, provider);
      if (update && !code) {
        const Location = githubAuthorizationUrl(`${state}.${id}`);
        return new Response(null, { status: 302, headers: { ...headers, Location } });
      }
      ensure(code && code.length <= 512, `Invalid ${name} authorization code.`, 400);
      const stateHash = await hashState(state);
      const { flowId, userId } = await ctx.runMutation(claim, { provider, stateHash });
      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, userId, id) }
          : { convex: await verifyTeam(code, userId) };
      await ctx.runMutation(save, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (error) {
      return failure(error, name);
    }
  });
}
