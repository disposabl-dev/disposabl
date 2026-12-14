import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyTeam } from "../lib/convex";
import { githubAuthorizationUrl, verifyInstallation } from "../lib/github";
import { ConfigurationError, ProviderUnavailable } from "../lib/oauth";
import { hashState } from "./flows";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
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

    const code = params.get("code");
    const setup = params.get("setup_action");
    const installationId = params.get("installation_id");
    const [state, selected, extra] = (params.get("state") ?? "").split(".");
    const id = installationId ?? selected;
    if (state.length !== 36 || extra !== undefined || (selected && installationId)) {
      return text("Invalid connection link.", 400);
    }
    if (provider === "github") {
      if (setup === "request") {
        return text("Ask a GitHub organization owner to approve the installation.", 403);
      }
      if (id !== undefined && (!/^[1-9]\d{0,15}$/.test(id) || !Number.isSafeInteger(Number(id)))) {
        return text("Invalid GitHub installation ID.", 400);
      }
    } else if (selected !== undefined) return text("Invalid Convex callback.", 400);

    try {
      if (provider === "github" && !code && installationId && setup === "update") {
        const location = githubAuthorizationUrl(`${state}.${installationId}`);
        return new Response(null, { status: 302, headers: { ...headers, Location: location } });
      }
      if (!code || code.length > 512) return text(`Invalid ${name} authorization code.`, 400);

      const { flowId, userId } = await ctx.runMutation(internal.connections.flows.claim, {
        provider,
        stateHash: await hashState(state),
      });
      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, id) }
          : { convex: await verifyTeam(code, userId) };
      await ctx.runMutation(internal.connections.internal.save, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (error) {
      if (error instanceof ConfigurationError) return text(`${name} connections are not configured.`, 503);
      if (error instanceof ProviderUnavailable) return text(error.data, 502);
      if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
      return text(`Couldn’t connect to ${name}. Please try again.`, 502);
    }
  });
}
