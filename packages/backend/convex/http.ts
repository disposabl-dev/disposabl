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
  ["/chat", "/apps", "/guides", "/settings", "/pricing", "/downloads", "/share"],
);

// Serve the SPA shell for deep-linked /apps/:slugOrId/publish routes on web refresh.
http.route({
  pathPrefix: "/apps/",
  method: "GET",
  handler: httpAction(async (ctx) => {
    const resolved = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
      path: "/apps.html",
      spaFallback: false,
    });
    if (!resolved?.storageUrl) return new Response("Page unavailable", { status: 503 });
    const res = await fetch(resolved.storageUrl);
    if (!res.ok) return new Response("Page unavailable", { status: 503 });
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

// Serve the SPA shell for /share/:token invite links on web refresh.
http.route({
  pathPrefix: "/share/",
  method: "GET",
  handler: httpAction(async (ctx) => {
    const resolved = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
      path: "/share.html",
      spaFallback: false,
    });
    if (!resolved?.storageUrl) return new Response("Page unavailable", { status: 503 });
    const res = await fetch(resolved.storageUrl);
    if (!res.ok) return new Response("Page unavailable", { status: 503 });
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
