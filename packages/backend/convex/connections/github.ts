import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { verifyInstallation } from "../lib/github";
import { hashState } from "./flows";

function text(message: string, status = 200) {
  return new Response(message, {
    status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

export const callback = httpAction(async (ctx, request) => {
  const { origin, searchParams: params } = new URL(request.url);
  if (origin !== new URL(env.CONVEX_SITE_URL).origin || params.size !== new Set(params.keys()).size) {
    return text("Invalid GitHub callback URL.", 400);
  }
  if (params.has("error")) return text("GitHub authorization was cancelled or denied.", 403);
  if (params.get("setup_action") === "request") {
    return text("Ask a GitHub organization owner to approve the installation.", 403);
  }

  const { state, code, installation_id: installationId } = Object.fromEntries(params);
  if (
    !state ||
    state.length !== 36 ||
    !code ||
    code.length > 512 ||
    !/^[1-9]\d{0,15}$/.test(installationId) ||
    !Number.isSafeInteger(Number(installationId))
  ) {
    return text("Invalid GitHub callback. Request a new connection link from Disposabl.", 400);
  }

  try {
    const flowId = await ctx.runQuery(internal.connections.flows.find, {
      provider: "github",
      stateHash: await hashState(state),
      now: Date.now(),
    });
    const github = await verifyInstallation(code, installationId);
    await ctx.runMutation(internal.connections.internal.saveGithub, { flowId, github });
    return text("GitHub connected. You may close this window.");
  } catch (error) {
    if (error instanceof ConvexError && typeof error.data === "string") return text(error.data, 403);
    return text("Couldn’t connect to GitHub. Please try again.", 502);
  }
});
