import { paymentsEnabled } from "@disposabl/kit/features";
import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { notification } from "@disposabl/kit/server/payments/stores";
import { components, internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { callback } from "./connections/flows";
import { relayFeedback } from "./deployments/feedback";
import { workflowEvent } from "./deployments/github";
import { callbackPath } from "./lib/core";
import { registerRoutes } from "./platformKeys";

const http = createHttpRouter(
  components.staticHosting,
  (http) => {
    registerRoutes(http);
    http.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });
    http.route({ path: "/github/feedback", method: "POST", handler: relayFeedback });
    for (const provider of ["github", "convex"] as const) {
      http.route({ path: callbackPath(provider), method: "GET", handler: callback(provider) });
    }
  },
  ["/chat", "/apps", "/guides", "/settings", "/pricing", "/downloads"],
);

if (paymentsEnabled) {
  http.route({
    method: "POST",
    path: "/payments/store",
    handler: httpAction(async (ctx, request) => {
      const secret = env.STORE_WEBHOOK_SECRET;
      const params = new URL(request.url).searchParams;
      const provided = params.get("key") ?? params.get("token");
      if (!secret || provided !== secret) {
        return new Response(null, { status: 401 });
      }
      const receipt = notification(await request.json());
      if (receipt) await ctx.runAction(internal.stores.reconcile, { receipt });
      return new Response(null, { status: 204 });
    }),
  });
}

export default http;
