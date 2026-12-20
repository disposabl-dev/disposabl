import { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, httpRouter, type HttpRouter } from "convex/server";
import { cliConfig } from "../../cli.generated";
import { apiEnabled, authenticationEnabled } from "../../features";
import { changelogPaths, legalPaths, openApiPaths, webPaths } from "../../routes";
import { mobileReturn } from "../auth/providers";
import { resolveBlogStaticRoute } from "./blog";
import { resolveChangelogStaticRoute } from "./changelog";
import { resolveDocsStaticRoute } from "./docs";
import { createInstallHandler } from "./install";
import { resolveOpenApiStaticRoute } from "./openapi";

const BODY_CACHE_MAX = 32;
const ASSET_META_TTL_MS = 15_000;
const bodyCache = new Map<string, string>();
const assetMetaCache = new Map<string, { etag?: string; storageUrl: string; expiresAt: number }>();
const PUBLIC_STATIC_PATHS = new Set<string>([...legalPaths, ...changelogPaths, ...openApiPaths]);

function etagMatches(ifNoneMatch: string | null, etag?: string): boolean {
  if (!ifNoneMatch || !etag) return false;
  const target = etag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((part) => {
    const clean = part.trim().replace(/^W\//, "");
    return clean === "*" || clean === target;
  });
}

function remember(map: Map<string, string>, key: string, value: string) {
  if (map.size >= BODY_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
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

  const serveStaticAsset = async (
    ctx: { runQuery: Parameters<Parameters<typeof httpActionGeneric>[0]>[0]["runQuery"] },
    request: Request,
    assetPath: string,
    opts: { contentType?: string; publicCache?: boolean; varyAccept?: boolean; cors?: boolean } = {},
  ): Promise<Response | null> => {
    const now = Date.now();
    let asset = assetMetaCache.get(assetPath);
    if (!asset || asset.expiresAt <= now) {
      const resolved = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
        path: assetPath,
        spaFallback: false,
      });
      if (!resolved?.storageUrl) return null;
      asset = { etag: resolved.etag, storageUrl: resolved.storageUrl, expiresAt: now + ASSET_META_TTL_MS };
      if (assetMetaCache.size >= BODY_CACHE_MAX) {
        const oldest = assetMetaCache.keys().next().value;
        if (oldest !== undefined) assetMetaCache.delete(oldest);
      }
      assetMetaCache.set(assetPath, asset);
    }

    const contentType = opts.contentType ?? "text/html; charset=utf-8";
    const isHtml = contentType.startsWith("text/html");
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      ...(isHtml ? { "Content-Security-Policy": "frame-ancestors 'none'", "Referrer-Policy": "no-referrer" } : {}),
      ...(opts.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
      "Cache-Control": opts.publicCache
        ? "public, max-age=60, stale-while-revalidate=300"
        : "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
      ...(opts.varyAccept ? { Vary: "Accept" } : {}),
      ...(asset.etag ? { ETag: asset.etag } : {}),
    };

    if (etagMatches(request.headers.get("If-None-Match"), asset.etag)) {
      return new Response(null, { status: 304, headers });
    }

    if (asset.etag) {
      const cached = bodyCache.get(asset.etag);
      if (cached !== undefined) return new Response(cached, { status: 200, headers });
    }

    const res = await fetch(asset.storageUrl);
    if (!res.ok) return null;
    const body = await res.text();
    if (asset.etag) remember(bodyCache, asset.etag, body);
    return new Response(body, { status: 200, headers });
  };

  // Serve One's extensionless routes and their HTML files with the same headers.
  const webPage = httpActionGeneric(async (ctx, request) => {
    const rawPath = new URL(request.url).pathname;
    const basePath = rawPath.endsWith(".html") ? rawPath.slice(0, -5) : rawPath;
    const html = await serveStaticAsset(
      ctx,
      request,
      rawPath.endsWith(".html") ? rawPath : `${rawPath}.html`,
      { publicCache: PUBLIC_STATIC_PATHS.has(basePath) },
    );
    return html ?? new Response("Page unavailable", { status: 503 });
  });

  for (const base of ["/changelog", "/changelog-full"] as const) {
    const handler = httpActionGeneric(async (ctx, request) =>
      resolveChangelogStaticRoute(
        base,
        new URL(request.url).pathname,
        request.headers.get("Accept"),
        (assetPath, contentType, varyAccept) =>
          serveStaticAsset(ctx, request, assetPath, { contentType, publicCache: true, varyAccept }),
      ),
    );
    http.route({ path: base, method: "GET", handler });
    http.route({ path: `${base}.html`, method: "GET", handler });
    http.route({ path: `${base}.md`, method: "GET", handler });
    http.route({ path: `${base}.json`, method: "GET", handler });
    http.route({ pathPrefix: `${base}/`, method: "GET", handler });
  }

  if (apiEnabled) {
    const openApiHandler = httpActionGeneric(async (ctx, request) =>
      resolveOpenApiStaticRoute(
        new URL(request.url).pathname,
        request.headers.get("Accept"),
        (assetPath, contentType, opts) =>
          serveStaticAsset(ctx, request, assetPath, {
            contentType,
            publicCache: true,
            varyAccept: opts?.varyAccept,
            cors: opts?.cors,
          }),
      ),
    );
    http.route({ path: "/openapi", method: "GET", handler: openApiHandler });
    http.route({ path: "/openapi.html", method: "GET", handler: openApiHandler });
    http.route({ path: "/openapi.json", method: "GET", handler: openApiHandler });
    http.route({ path: "/openapi.md", method: "GET", handler: openApiHandler });
  }

  const docsHandler = httpActionGeneric(async (ctx, request) =>
    resolveDocsStaticRoute(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      (assetPath, contentType, opts) =>
        serveStaticAsset(ctx, request, assetPath, {
          contentType,
          publicCache: true,
          varyAccept: opts?.varyAccept,
          cors: opts?.cors,
        }),
    ),
  );
  http.route({ path: "/docs", method: "GET", handler: docsHandler });
  http.route({ path: "/docs.html", method: "GET", handler: docsHandler });
  http.route({ path: "/docs.md", method: "GET", handler: docsHandler });
  http.route({ pathPrefix: "/docs/", method: "GET", handler: docsHandler });

  const blogHandler = httpActionGeneric(async (ctx, request) =>
    resolveBlogStaticRoute(
      new URL(request.url).pathname,
      request.headers.get("Accept"),
      (assetPath, contentType, opts) =>
        serveStaticAsset(ctx, request, assetPath, {
          contentType,
          publicCache: true,
          varyAccept: opts?.varyAccept,
          cors: opts?.cors,
        }),
    ),
  );
  http.route({ path: "/blog", method: "GET", handler: blogHandler });
  http.route({ path: "/blog.html", method: "GET", handler: blogHandler });
  http.route({ path: "/blog.md", method: "GET", handler: blogHandler });
  http.route({ path: "/blog.json", method: "GET", handler: blogHandler });
  http.route({ pathPrefix: "/blog/", method: "GET", handler: blogHandler });

  for (const llmPath of ["/llms.txt", "/llms-full.txt"] as const) {
    http.route({
      path: llmPath,
      method: "GET",
      handler: httpActionGeneric(async (ctx, request) => {
        const res = await serveStaticAsset(ctx, request, llmPath, {
          contentType: "text/plain; charset=utf-8",
          publicCache: true,
          cors: true,
        });
        return res ?? new Response("Not Found", { status: 404 });
      }),
    });
  }

  const customPathSet = new Set([...changelogPaths, ...openApiPaths]);
  for (const path of [...webPaths, ...pages]) {
    if (customPathSet.has(path)) continue;
    http.route({ path, method: "GET", handler: webPage });
    http.route({ path: path + ".html", method: "GET", handler: webPage });
  }
  registerStaticRoutes(http, hosting, { spaFallback: false });
  return http;
}
