import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, httpRouter, type HttpRouter } from "convex/server";
import { authenticationEnabled } from "../../features";
import { webPaths } from "../../routes";
import { mobileReturn } from "../auth/providers";

export function createHttpRouter(
  hosting: Parameters<typeof registerStaticRoutes>[1],
  registerRoutes: (http: HttpRouter) => void,
  pages: string[] = [],
) {
  const http = httpRouter();
  if (authenticationEnabled) {
    registerRoutes(http);
    http.route({ path: "/auth/mobile", method: "GET", handler: mobileReturn });
  }

  // Serve One's extensionless routes and their HTML files with the same headers.
  const webPage = httpActionGeneric(async (ctx, request) => {
    const path = new URL(request.url).pathname;
    const page = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path: path.endsWith(".html") ? path : `${path}.html`,
      spaFallback: false,
    });
    if (!page?.storageUrl) return new Response("Page unavailable", { status: 503 });
    const html = await fetch(page.storageUrl);
    if (!html.ok) return new Response("Page unavailable", { status: 502 });
    return new Response(html.body, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  for (const path of [...webPaths, ...pages]) {
    http.route({ path, method: "GET", handler: webPage });
    http.route({ path: path + ".html", method: "GET", handler: webPage });
  }
  registerStaticRoutes(http, hosting, { spaFallback: false });
  return http;
}
