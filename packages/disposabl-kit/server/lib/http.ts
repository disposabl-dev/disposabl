import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, httpRouter, type HttpRouter } from "convex/server";
import changelog, { fullChangelog } from "../../changelog.generated";
import { cliConfig } from "../../cli.generated";
import { authenticationEnabled } from "../../features";
import { changelogPaths, webPaths } from "../../routes";
import { mobileReturn } from "../auth/providers";
import { resolveChangelogResponse, resolveFullChangelogResponse } from "./changelog";
import { createInstallHandler } from "./install";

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
  if (cliConfig) {
    http.route({ path: "/install.sh", method: "GET", handler: createInstallHandler(cliConfig) });
  }

  const fetchStaticHtml = async (
    ctx: { runQuery: Parameters<Parameters<typeof httpActionGeneric>[0]>[0]["runQuery"] },
    assetPath: string,
  ): Promise<Response | null> => {
    const page = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path: assetPath,
      spaFallback: false,
    });
    if (!page?.storageUrl) return null;
    const html = await fetch(page.storageUrl);
    return html.ok ? html : null;
  };

  // Serve One's extensionless routes and their HTML files with the same headers.
  const webPage = httpActionGeneric(async (ctx, request) => {
    const path = new URL(request.url).pathname;
    const html = await fetchStaticHtml(ctx, path.endsWith(".html") ? path : `${path}.html`);
    if (!html) return new Response("Page unavailable", { status: 503 });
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

  const changelogRoute = httpActionGeneric(async (ctx, request) =>
    resolveChangelogResponse(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      changelog,
      (assetPath) => fetchStaticHtml(ctx, assetPath),
    ),
  );

  const fullChangelogRoute = httpActionGeneric(async (ctx, request) =>
    resolveFullChangelogResponse(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      fullChangelog,
      (assetPath) => fetchStaticHtml(ctx, assetPath),
    ),
  );

  http.route({ path: "/changelog", method: "GET", handler: changelogRoute });
  http.route({ path: "/changelog.html", method: "GET", handler: changelogRoute });
  http.route({ path: "/changelog.md", method: "GET", handler: changelogRoute });
  http.route({ path: "/changelog.json", method: "GET", handler: changelogRoute });
  http.route({ pathPrefix: "/changelog/", method: "GET", handler: changelogRoute });

  http.route({ path: "/changelog-full", method: "GET", handler: fullChangelogRoute });
  http.route({ path: "/changelog-full.html", method: "GET", handler: fullChangelogRoute });
  http.route({ path: "/changelog-full.md", method: "GET", handler: fullChangelogRoute });
  http.route({ path: "/changelog-full.json", method: "GET", handler: fullChangelogRoute });
  http.route({ pathPrefix: "/changelog-full/", method: "GET", handler: fullChangelogRoute });

  const changelogPathSet = new Set(changelogPaths);
  for (const path of [...webPaths, ...pages]) {
    if (changelogPathSet.has(path)) continue;
    http.route({ path, method: "GET", handler: webPage });
    http.route({ path: path + ".html", method: "GET", handler: webPage });
  }
  registerStaticRoutes(http, hosting, { spaFallback: false });
  return http;
}
