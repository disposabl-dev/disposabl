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
import { POSTHOG_CIMD_PATH, renderPostHogCimdDocument } from "./lib/posthog";
import { resolveStartRouteTarget } from "./lib/startRoute";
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
    router.route({
      path: POSTHOG_CIMD_PATH,
      method: "GET",
      handler: httpAction(
        async () =>
          new Response(JSON.stringify(renderPostHogCimdDocument(), null, 2), {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Access-Control-Allow-Origin": "*",
              "Cache-Control": "public, max-age=300",
              "X-Content-Type-Options": "nosniff",
            },
          }),
      ),
    });
    for (const provider of ["github", "convex", "cloudflare", "googleCloud", "posthog"] as const)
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

const etagMatches = (ifNoneMatch: string | null, etag?: string) => {
  if (!ifNoneMatch || !etag) return false;
  const target = etag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((part) => {
    const candidate = part.trim().replace(/^W\//, "");
    return candidate === "*" || candidate === target;
  });
};

const serveStartRoute = httpAction(async (ctx, request) => {
  const target = resolveStartRouteTarget(
    new URL(request.url).pathname,
    request.headers.get("Accept"),
  );
  const resolved = await ctx.runQuery(components.staticHosting.lib.resolveAssetForHttp, {
    path: target.assetPath,
    spaFallback: false,
  });
  if (!resolved?.storageUrl) return new Response("Not Found", { status: 404 });

  const isHtml = target.contentType.startsWith("text/html");
  const headers: Record<string, string> = {
    "Content-Type": target.contentType,
    ...(isHtml
      ? { "Content-Security-Policy": "frame-ancestors 'none'", "Referrer-Policy": "no-referrer" }
      : {}),
    ...(target.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
    "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    "X-Content-Type-Options": "nosniff",
    ...(target.varyAccept ? { Vary: "Accept" } : {}),
    ...(resolved.etag ? { ETag: resolved.etag } : {}),
  };

  if (etagMatches(request.headers.get("If-None-Match"), resolved.etag)) {
    return new Response(null, { status: 304, headers });
  }

  const res = await fetch(resolved.storageUrl);
  if (!res.ok) return new Response("Page unavailable", { status: 503 });
  return new Response(await res.text(), { status: 200, headers });
});

for (const path of ["/start", "/start/", "/start.md", "/start.html"] as const) {
  http.route({ path, method: "GET", handler: serveStartRoute });
}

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
