import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyTeam } from "../lib/convex";
import { githubAuthorizationUrl, verifyInstallation } from "../lib/github";
import { ConfigurationError } from "../lib/oauth";
import { hashState } from "./flows";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const text = (message: string, status = 200) => new Response(message, { status, headers });

export function callback(provider: "github" | "convex") {
  const name = provider === "github" ? "GitHub" : "Convex";
  return httpAction(async (ctx, request) => {
    const { origin, searchParams: params } = new URL(request.url);
    const keys = [...params.keys()];
    if (origin !== new URL(env.CONVEX_SITE_URL).origin || keys.length !== new Set(keys).size) {
      return text(`Invalid ${name} callback URL.`, 400);
    }
    if (params.has("error")) return text(`${name} authorization was cancelled or denied.`, 403);

    const { code, setup_action, installation_id } = Object.fromEntries(params);
    const [state, selected, extra] = (params.get("state") ?? "").split(".");
    const id = installation_id ?? selected;
    if (state.length !== 36 || extra !== undefined || (selected && installation_id)) {
      return text("Invalid connection link.", 400);
    }
    if (provider === "github") {
      if (setup_action === "request") {
        return text("Ask a GitHub organization owner to approve the installation.", 403);
      }
      if (id !== undefined && (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id)))) {
        return text("Invalid GitHub installation ID.", 400);
      }
    } else if (selected !== undefined) return text("Invalid Convex callback.", 400);

    try {
      const { flowId, userId } = await ctx.runQuery(internal.connections.flows.find, {
        provider,
        stateHash: await hashState(state),
        now: Date.now(),
      });
      if (provider === "github" && !code && installation_id && setup_action === "update") {
        const location = githubAuthorizationUrl(`${state}.${installation_id}`);
        return new Response(null, { status: 302, headers: { ...headers, Location: location } });
      }
      if (!code || code.length > 512) return text(`Invalid ${name} authorization code.`, 400);

      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, id) }
          : { convex: await verifyTeam(code, userId) };
      await ctx.runMutation(internal.connections.internal.save, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (error) {
      if (error instanceof ConfigurationError) return text(error.data, 500);
      if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
      return text(`Couldn’t connect to ${name}. Please try again.`, 502);
    }
  });
}
