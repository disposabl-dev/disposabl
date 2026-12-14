import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyTeam } from "../lib/convex";
import { verifyInstallation } from "../lib/github";
import { hashState } from "./flows";

function text(message: string, status = 200) {
  return new Response(message, {
    status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export function callback(provider: "github" | "convex") {
  const name = provider === "github" ? "GitHub" : "Convex";
  return httpAction(async (ctx, request) => {
    const { origin, searchParams: params } = new URL(request.url);
    if (origin !== new URL(env.CONVEX_SITE_URL).origin || params.size !== new Set(params.keys()).size) {
      return text(`Invalid ${name} callback URL.`, 400);
    }
    if (params.has("error")) return text(`${name} authorization was cancelled or denied.`, 403);

    const { state, code, installation_id: installationId, setup_action } = Object.fromEntries(params);
    if (provider === "github") {
      if (setup_action === "request")
        return text("Ask a GitHub organization owner to approve the installation.", 403);
      if (!/^[1-9]\d{0,15}$/.test(installationId) || !Number.isSafeInteger(Number(installationId))) {
        return text("Invalid GitHub installation ID.", 400);
      }
    }
    if (state?.length !== 36 || !code || code.length > 512) {
      return text(`Invalid ${name} callback. Request a new connection link from Disposabl.`, 400);
    }

    try {
      const { flowId, userId } = await ctx.runQuery(internal.connections.flows.find, {
        provider,
        stateHash: await hashState(state),
        now: Date.now(),
      });
      const connection =
        provider === "github"
          ? { github: await verifyInstallation(code, installationId) }
          : { convex: await verifyTeam(code, userId) };
      await ctx.runMutation(internal.connections.internal.save, { flowId, connection });
      return text(`${name} connected. You may close this window.`);
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
      return text(`Couldn’t connect to ${name}. Please try again.`, 502);
    }
  });
}
