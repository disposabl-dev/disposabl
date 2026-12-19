import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, httpRouter, type HttpRouter } from "convex/server";
import changelog, { fullChangelog } from "../../changelog.generated";
import { cliConfig } from "../../cli.generated";
import { authenticationEnabled } from "../../features";
import { changelogPaths, legalPaths, webPaths } from "../../routes";
import { mobileReturn } from "../auth/providers";
import { resolveChangelogResponse, resolveFullChangelogResponse } from "./changelog";
import { createInstallHandler } from "./install";

const HTML_CACHE_MAX = 32;
const htmlCache = new Map<string, string>();
const PUBLIC_STATIC_PATHS = new Set<string>([...legalPaths, ...changelogPaths]);

function etagMatches(ifNoneMatch: string | null, etag?: string): boolean {
  if (!ifNoneMatch || !etag) return false;
  const target = etag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((part) => {
    const clean = part.trim().replace(/^W\//, "");
    return clean === "*" || clean === target;
  });
}

function rememberHtml(etag: string, body: string) {
  if (htmlCache.size >= HTML_CACHE_MAX) {
    const oldest = htmlCache.keys().next().value;
    if (oldest !== undefined) htmlCache.delete(oldest);
  }
  htmlCache.set(etag, body);
}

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

  const serveStaticHtml = async (
    ctx: { runQuery: Parameters<Parameters<typeof httpActionGeneric>[0]>[0]["runQuery"] },
    request: Request,
    assetPath: string,
    opts: { publicCache?: boolean; varyAccept?: boolean } = {},
  ): Promise<Response | null> => {
    const page = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path: assetPath,
      spaFallback: false,
    });
    if (!page?.storageUrl) return null;

    const headers: Record<string, string> = {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": opts.publicCache
        ? "public, max-age=60, stale-while-revalidate=300"
        : "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(opts.varyAccept ? { Vary: "Accept" } : {}),
      ...(page.etag ? { ETag: page.etag } : {}),
    };

    if (opts.publicCache && etagMatches(request.headers.get("If-None-Match"), page.etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (page.etag) {
      const cached = htmlCache.get(page.etag);
      if (cached !== undefined) return new Response(cached, { status: 200, headers });
    }

    const res = await fetch(page.storageUrl);
    if (!res.ok) return null;
    const body = await res.text();
    if (page.etag) rememberHtml(page.etag, body);
    return new Response(body, { status: 200, headers });
  };

  // Serve One's extensionless routes and their HTML files with the same headers.
  const webPage = httpActionGeneric(async (ctx, request) => {
    const rawPath = new URL(request.url).pathname;
    const basePath = rawPath.endsWith(".html") ? rawPath.slice(0, -5) : rawPath;
    const html = await serveStaticHtml(
      ctx,
      request,
      rawPath.endsWith(".html") ? rawPath : `${rawPath}.html`,
      { publicCache: PUBLIC_STATIC_PATHS.has(basePath) },
    );
    return html ?? new Response("Page unavailable", { status: 503 });
  });

  const changelogRoute = httpActionGeneric(async (ctx, request) =>
    resolveChangelogResponse(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      changelog,
      (assetPath) => serveStaticHtml(ctx, request, assetPath, { publicCache: true, varyAccept: true }),
    ),
  );

  const fullChangelogRoute = httpActionGeneric(async (ctx, request) =>
    resolveFullChangelogResponse(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      fullChangelog,
      (assetPath) => serveStaticHtml(ctx, request, assetPath, { publicCache: true, varyAccept: true }),
    ),
  );

  for (const [base, handler] of [
    ["/changelog", changelogRoute],
    ["/changelog-full", fullChangelogRoute],
  ] as const) {
    http.route({ path: base, method: "GET", handler });
    http.route({ path: `${base}.html`, method: "GET", handler });
    http.route({ path: `${base}.md`, method: "GET", handler });
    http.route({ path: `${base}.json`, method: "GET", handler });
    http.route({ pathPrefix: `${base}/`, method: "GET", handler });
  }

  const changelogPathSet = new Set(changelogPaths);
  for (const path of [...webPaths, ...pages]) {
    if (changelogPathSet.has(path)) continue;
    http.route({ path, method: "GET", handler: webPage });
    http.route({ path: path + ".html", method: "GET", handler: webPage });
  }
  registerStaticRoutes(http, hosting, { spaFallback: false });
  return http;
}
