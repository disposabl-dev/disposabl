import { emailFlowPaths } from "@disposabl/kit/routes";
import { feedbackRelayPath } from "@disposabl/kit/server/feedback";
import { createHttpRouter } from "@disposabl/kit/server/lib/http";
import { storeWebhook } from "@disposabl/kit/server/payments/api";
import { features, paymentsEnabled } from "./features";
import { catalog } from "../../../payments";
import platforms from "../platforms.generated.json";
import { components } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { callback } from "./connections/flows";
import { workflowEvent } from "./deployments/github";
import { relay } from "./notifications/relay";
import { appleWebhook, publishMailWebhook } from "./publish/webhooks";
import { relayFeedback } from "./feedbackRelay";
import { callbackPath } from "./lib/core";
import { registerRoutes } from "./platformKeys";

const http = createHttpRouter(
  components.staticHosting,
  (router) => {
    registerRoutes(router);
    router.route({ path: "/api/notifications", method: "POST", handler: relay });
    router.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });
    router.route({ path: "/webhooks/apple", method: "POST", handler: appleWebhook });
    router.route({ path: "/webhooks/publish-mail", method: "POST", handler: publishMailWebhook });
    router.route({ path: feedbackRelayPath, method: "POST", handler: relayFeedback });
    for (const provider of ["github", "convex", "cloudflare", "googleCloud"] as const)
      router.route({ path: callbackPath(provider), method: "GET", handler: callback(provider) });
  },
  [
    ...emailFlowPaths,
    "/download",
    "/chat",
    "/apps",
    "/guides",
    "/settings",
    "/pricing",
    "/downloads",
    "/showcase",
  ],
  { features, cliConfig: platforms.cli },
);

// Serve the SPA shell for deep-linked /apps/:slugOrId and /apps/:slugOrId/settings routes on web refresh.
http.route({
  pathPrefix: "/apps/",
  method: "GET",
  handler: httpAction(async (ctx) => {
    const resolved = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
      path: "/apps.html",
      spaFallback: false,
    });
    const res = resolved?.storageUrl ? await fetch(resolved.storageUrl) : null;
    if (!res?.ok) return new Response("Page unavailable", { status: 503 });
    return new Response(await res.text(), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "public, max-age=0, must-revalidate",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }),
});

if (paymentsEnabled)
  http.route({
    method: "POST",
    path: "/payments/store",
    handler: storeWebhook({ env, features, catalog }),
  });

export default http;
