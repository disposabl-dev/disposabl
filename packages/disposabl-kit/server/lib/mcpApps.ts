import { MODERN_PROTOCOL_VERSIONS, type McpServer, type McpUser, type ToolCtx } from "@convex-dev/mcp";
import type { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, type HttpRouter } from "convex/server";
import type { McpUiCsp, McpUiMeta } from "./functions";

export const MCP_APP_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_LEGACY_URI_KEY = "ui/resourceUri";
export const MCP_APP_ASSET_PREFIX = "/_mcp-apps/";

const META_PREFIX = "io.modelcontextprotocol/";
const TARGET_PATH_RE = /^[a-z0-9][a-z0-9/_-]*$/i;
const UI_HTML_CACHE_MAX = 16;

export type StaticHostingLike = Parameters<typeof registerStaticRoutes>[1];
export type ResolvedMcpUiToolMeta = { resourceUri: string; visibility?: Array<"model" | "app"> };
export type ResolvedMcpUiResource = {
  name: string; target: string; exportName?: string; primaryTool: string; uri: string;
  assetPath: string; title: string; description: string; scopes: string[]; csp?: McpUiCsp; prefersBorder?: boolean;
};
export type McpUiHtmlLoader = (ctx: ToolCtx, resource: ResolvedMcpUiResource) => Promise<string | null>;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app";
const humanize = (s: string) => s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const toKebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/_+/g, "-").toLowerCase();
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isResourceMethod = (v: unknown): v is Record<string, unknown> => isObj(v) && v.jsonrpc === "2.0" && (v.method === "resources/list" || v.method === "resources/read");
const metaOf = (msg: Record<string, unknown>) => (isObj(msg.params) && isObj(msg.params._meta) ? msg.params._meta : undefined);
const jsonRes = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const rpcErr = (id: unknown, code: number, message: string, status = 400) =>
  jsonRes({ jsonrpc: "2.0", id: typeof id === "string" || typeof id === "number" ? id : null, error: { code, message } }, status);

export function normalizeUiTarget(raw: string): { slug: string; target: string } {
  const target = raw.trim().replace(/^\.\//, "").replace(/^\/+|\/+$/g, "").replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");
  if (!target || target.includes("..") || !TARGET_PATH_RE.test(target)) {
    throw new Error(`Invalid MCP App UI target "${raw}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`);
  }
  const deduped: string[] = [];
  for (const part of target.replace(/^components\//i, "").split("/").filter(Boolean).map(toKebab)) {
    const prev = deduped[deduped.length - 1];
    if (prev && (part === prev || part.startsWith(`${prev}-`))) deduped[deduped.length - 1] = part;
    else deduped.push(part);
  }
  return { slug: deduped.join("-").replace(/-+/g, "-"), target };
}

export const normalizeResourceName = (raw: string) => normalizeUiTarget(raw).slug;

function mergeCsp(a?: McpUiCsp, b?: McpUiCsp): McpUiCsp | undefined {
  if (!a || !b) return a ?? b;
  const out: McpUiCsp = {};
  for (const k of ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"] as const) {
    const merged = [...new Set([...(a[k] ?? []), ...(b[k] ?? [])])];
    if (merged.length) out[k] = merged;
  }
  return out;
}

export function buildMcpAppRegistry(
  serverName: string,
  bindings: ReadonlyArray<{ toolName: string; scope: string; description: string; ui: string | McpUiMeta }>,
) {
  const host = slugify(serverName);
  const toolMeta = new Map<string, ResolvedMcpUiToolMeta>();
  const resources = new Map<string, ResolvedMcpUiResource>();
  for (const binding of bindings) {
    const config: McpUiMeta = typeof binding.ui === "string" ? { component: binding.ui } : binding.ui;
    const rawTarget = config.component ?? config.resource;
    if (!rawTarget) throw new Error(`MCP tool "${binding.toolName}" has ui metadata without a component path.`);
    const { slug: name, target } = normalizeUiTarget(rawTarget);
    const uri = `ui://${host}/${name}.html`;
    toolMeta.set(binding.toolName, { resourceUri: uri, ...(config.visibility?.length ? { visibility: config.visibility } : {}) });
    const existing = resources.get(uri);
    if (existing) {
      if (!existing.scopes.includes(binding.scope)) existing.scopes.push(binding.scope);
      if (config.title) existing.title = config.title;
      if (config.description) existing.description = config.description;
      if (config.export) existing.exportName = config.export;
      if (config.csp) existing.csp = mergeCsp(existing.csp, config.csp);
      if (config.prefersBorder !== undefined) existing.prefersBorder = config.prefersBorder;
    } else {
      resources.set(uri, {
        name, target, ...(config.export ? { exportName: config.export } : {}), primaryTool: binding.toolName,
        uri, assetPath: `${MCP_APP_ASSET_PREFIX}${name}.html`, title: config.title ?? humanize(name),
        description: config.description ?? binding.description, scopes: [binding.scope],
        ...(config.csp ? { csp: config.csp } : {}), ...(config.prefersBorder !== undefined ? { prefersBorder: config.prefersBorder } : {}),
      });
    }
  }
  return { toolMeta, resources };
}

function lruSet<V>(map: Map<string, V>, key: string, value: V) {
  if (map.size >= UI_HTML_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function createStaticHostingUiLoader(hosting: StaticHostingLike): McpUiHtmlLoader {
  const metaCache = new Map<string, { etag?: string; storageUrl: string; expiresAt: number }>();
  const cache = new Map<string, string>();
  return async (ctx, resource) => {
    const now = Date.now();
    let asset = metaCache.get(resource.assetPath);
    if (!asset || asset.expiresAt <= now) {
      const resolved = await ctx.runQuery(hosting.lib.resolveAssetForHttp, { path: resource.assetPath, spaFallback: false });
      if (!resolved?.storageUrl) return null;
      asset = { etag: resolved.etag, storageUrl: resolved.storageUrl, expiresAt: now + 15_000 };
      lruSet(metaCache, resource.assetPath, asset);
    }
    if (asset.etag && cache.has(asset.etag)) return cache.get(asset.etag)!;
    const response = await fetch(asset.storageUrl);
    if (!response.ok) return null;
    const html = await response.text();
    if (asset.etag) lruSet(cache, asset.etag, html);
    return html;
  };
}

function decodeHeaderValue(value: string | null): string | null {
  const m = value?.match(/^=\?base64\?(.*)\?=$/);
  if (!m) return value;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function applyMcpCors(server: McpServer, request: Request, response: Response): Response {
  const origin = request.headers.get("Origin");
  if (origin && server.options.allowedOrigins?.includes(origin)) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Vary", "Origin");
    response.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID");
    response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  }
  return response;
}

const PUBLIC_OAUTH_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};

function unauthorizedResponse(server: McpServer, request: Request): Response {
  const hasAuth = Boolean(request.headers.get("Authorization"));
  const resourceMetadataUrl = `${server.siteUrl}/.well-known/oauth-protected-resource${server.path}`;
  const authServerMetadataUrl = `${server.siteUrl}/.well-known/oauth-authorization-server`;
  // Omit the full tool scope list on initial 401 challenges (RFC 6750/9728):
  // clients discover scopes_supported via PRM and @convex-dev/mcp grants all
  // scopes when omitted. Step-up 403 responses still carry the required scope.
  const params = [
    `resource_metadata="${resourceMetadataUrl}"`,
    ...(hasAuth ? ['error="invalid_token"'] : []),
  ];
  return applyMcpCors(
    server,
    request,
    jsonRes(
      {
        error: hasAuth ? "invalid_token" : "unauthorized",
        error_description: hasAuth
          ? `Access token is invalid or expired. Re-authenticate via OAuth using ${resourceMetadataUrl} or manage connections at ${server.options.consentUrl}.`
          : `Authentication required. Connect via OAuth using ${resourceMetadataUrl} (authorization server: ${authServerMetadataUrl}, consent page: ${server.options.consentUrl}).`,
        resource_metadata: resourceMetadataUrl,
        authorization_server: authServerMetadataUrl,
      },
      401,
      { "WWW-Authenticate": `Bearer ${params.join(", ")}` },
    ),
  );
}

const resourceVisible = (r: ResolvedMcpUiResource, user: McpUser) => r.scopes.length === 0 || r.scopes.some((s) => user.scopes.includes(s));
function resourceUiMeta(r: ResolvedMcpUiResource) {
  const ui = { ...(r.csp ? { csp: r.csp } : {}), ...(r.prefersBorder !== undefined ? { prefersBorder: r.prefersBorder } : {}) };
  return Object.keys(ui).length ? { ui } : undefined;
}

function enrichRpcPayload(payload: unknown, methodsById: Map<string | number, string>, toolMeta: Map<string, ResolvedMcpUiToolMeta>): unknown {
  if (Array.isArray(payload)) return payload.map((item) => enrichRpcPayload(item, methodsById, toolMeta));
  if (!isObj(payload) || !isObj(payload.result)) return payload;
  const method = typeof payload.id === "string" || typeof payload.id === "number" ? methodsById.get(payload.id) : undefined;
  if (method === "initialize" || method === "server/discover") {
    const caps = isObj(payload.result.capabilities) ? payload.result.capabilities : {};
    const extensions = isObj(caps.extensions) ? caps.extensions : {};
    return { ...payload, result: { ...payload.result, capabilities: { ...caps, resources: { listChanged: false }, extensions: { ...extensions, [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } } } } };
  }
  if (method === "tools/list" && Array.isArray(payload.result.tools)) {
    return {
      ...payload,
      result: {
        ...payload.result,
        tools: payload.result.tools.map((entry) => {
          const ui = isObj(entry) && typeof entry.name === "string" ? toolMeta.get(entry.name) : undefined;
          return ui
            ? { ...entry, _meta: { ...(isObj(entry._meta) ? entry._meta : {}), [MCP_APP_LEGACY_URI_KEY]: ui.resourceUri, ui: { resourceUri: ui.resourceUri, ...(ui.visibility ? { visibility: ui.visibility } : {}) } } }
            : entry;
        }),
      },
    };
  }
  return payload;
}

export const GATEWAY_ORIGIN_HEADER = "x-disposabl-origin";
export const GATEWAY_ORIGIN_SIG_HEADER = "x-disposabl-origin-sig";
export const GATEWAY_ORIGIN_PUBLIC_KEY =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE8Hb3ik1tmOcAtI4TlNMXNpncQStV2KcHfc42SwTMRltJ058Dj94B4+Mct4f8A7wMBY/zOXFLJJDpIMb5iK8WyA==";

const CONVEX_SITE_OR_CLOUD_RE = /\.(?:convex\.site|convex\.cloud)$/i;
const encoder = new TextEncoder();
const publicKeyCache = new Map<string, Promise<CryptoKey>>();

function decodeBase64(input: string): Uint8Array<ArrayBuffer> {
  const bin = atob(input);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
    return decodeBase64(padded);
  } catch {
    return null;
  }
}

function getGatewayVerifyKey(spkiBase64: string): Promise<CryptoKey> {
  let cached = publicKeyCache.get(spkiBase64);
  if (!cached) {
    cached = crypto.subtle.importKey(
      "spki",
      decodeBase64(spkiBase64),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    publicKeyCache.set(spkiBase64, cached);
  }
  return cached;
}

export async function verifyGatewayOrigin(
  request: Request,
  publicKeyBase64 = GATEWAY_ORIGIN_PUBLIC_KEY,
): Promise<string | null> {
  const claimedRaw = request.headers.get(GATEWAY_ORIGIN_HEADER)?.trim();
  const sigRaw = request.headers.get(GATEWAY_ORIGIN_SIG_HEADER)?.trim();
  if (!claimedRaw || !sigRaw) return null;
  let claimed: URL;
  let upstreamOrigin: string;
  try {
    claimed = new URL(claimedRaw);
    upstreamOrigin = new URL(request.url).origin;
  } catch {
    return null;
  }
  if (claimed.protocol !== "https:" || claimed.origin !== claimedRaw || CONVEX_SITE_OR_CLOUD_RE.test(claimed.hostname)) {
    return null;
  }
  const sig = decodeBase64Url(sigRaw);
  if (!sig) return null;
  try {
    const key = await getGatewayVerifyKey(publicKeyBase64);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      sig,
      encoder.encode(`${upstreamOrigin}\n${claimed.origin}`),
    );
    return ok ? claimed.origin : null;
  } catch {
    return null;
  }
}

type HttpActionInvoker = (request: Request) => Promise<Response>;
const serverRouteHandlerCache = new WeakMap<McpServer, Map<string, HttpActionInvoker>>();

function getServerRouteInvoker(activeServer: McpServer, method: string, path: string): HttpActionInvoker | undefined {
  let routes = serverRouteHandlerCache.get(activeServer);
  if (!routes) {
    routes = new Map<string, HttpActionInvoker>();
    const capture = {
      route: (spec: Parameters<HttpRouter["route"]>[0]) => {
        if ("path" in spec) {
          const invoke = (spec.handler as unknown as { invokeHttpAction?: HttpActionInvoker }).invokeHttpAction;
          if (invoke) routes!.set(`${spec.method} ${spec.path}`, invoke);
        }
      },
    } as HttpRouter;
    activeServer.registerRoutes(capture);
    serverRouteHandlerCache.set(activeServer, routes);
  }
  return routes.get(`${method} ${path}`);
}

export function registerMcpRoutesWithApps(
  http: HttpRouter,
  server: McpServer,
  config: {
    toolMeta: Map<string, ResolvedMcpUiToolMeta>;
    resources: Map<string, ResolvedMcpUiResource>;
    readHtml?: McpUiHtmlLoader;
    resolveServer?: (request: Request) => Promise<McpServer>;
  },
) {
  const hasApps = config.resources.size > 0;
  const resolveServer = config.resolveServer ?? (async () => server);
  const serverInfo = { name: server.options.name, version: server.options.version, ...(server.options.title ? { title: server.options.title } : {}) };

  const handleResourceRequest = async (
    ctx: ToolCtx,
    activeServer: McpServer,
    request: Request,
    body: Record<string, unknown>,
    user: McpUser,
    isModern: boolean,
  ): Promise<Response> => {
    const method = body.method as string;
    const id = body.id;
    if (id === undefined) return new Response(null, { status: 202 });
    if (typeof id !== "string" && typeof id !== "number") return rpcErr(null, -32600, "Invalid Request");

    const params = isObj(body.params) ? body.params : {};
    if (isModern) {
      const meta = metaOf(body) ?? {};
      const version = meta[`${META_PREFIX}protocolVersion`];
      if (typeof version !== "string" || !isObj(meta[`${META_PREFIX}clientCapabilities`])) {
        return rpcErr(id, -32602, `Missing _meta["${META_PREFIX}protocolVersion"] or _meta["${META_PREFIX}clientCapabilities"]`);
      }
      if (!MODERN_PROTOCOL_VERSIONS.includes(version)) return rpcErr(id, -32022, "Unsupported protocol version");
      if (request.headers.get("MCP-Protocol-Version") !== version) return rpcErr(id, -32020, "Header mismatch: MCP-Protocol-Version mismatch");
      if (request.headers.get("Mcp-Method") !== method) return rpcErr(id, -32020, "Header mismatch: Mcp-Method mismatch");
      if (method === "resources/read" && decodeHeaderValue(request.headers.get("Mcp-Name")) !== params.uri) {
        return rpcErr(id, -32020, "Header mismatch: Mcp-Name does not match the request body");
      }
    }

    const ok = (value: Record<string, unknown>) =>
      jsonRes({ jsonrpc: "2.0", id, result: isModern ? { resultType: "complete", ...value, _meta: { [`${META_PREFIX}serverInfo`]: serverInfo } } : value }, 200);

    if (method === "resources/list") {
      const resources = [...config.resources.values()]
        .filter((r) => resourceVisible(r, user))
        .map((r) => ({ uri: r.uri, name: r.name, title: r.title, description: r.description, mimeType: MCP_APP_MIME_TYPE, ...(resourceUiMeta(r) ? { _meta: resourceUiMeta(r) } : {}) }));
      return ok(isModern ? { resources, ttlMs: 300_000, cacheScope: "private" } : { resources });
    }

    const uri = typeof params.uri === "string" ? params.uri : "";
    const resource = config.resources.get(uri);
    if (!resource) return rpcErr(id, -32002, `Resource not found: ${uri}`, 200);
    if (!resourceVisible(resource, user)) {
      return jsonRes({ error: "insufficient_scope" }, 403, {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${resource.scopes[0] ?? ""}", resource_metadata="${activeServer.siteUrl}/.well-known/oauth-protected-resource${activeServer.path}"`,
      });
    }
    const html = config.readHtml ? await config.readHtml(ctx, resource) : null;
    if (!html) {
      return rpcErr(
        id, -32002,
        config.readHtml
          ? `UI bundle not built or deployed yet for ${uri} (${resource.assetPath}).`
          : `MCP App UI hosting is not configured for ${uri}. Pass \`hosting: components.staticHosting\` to createPlatforms.`,
        200,
      );
    }
    const meta = resourceUiMeta(resource);
    return ok({ contents: [{ uri: resource.uri, mimeType: MCP_APP_MIME_TYPE, text: html, ...(meta ? { _meta: meta } : {}) }] });
  };

  const wrappedPostHandler = httpActionGeneric(async (ctx, request) => {
    const activeServer = await resolveServer(request);
    const rawBody = await request.text();
    const forward = async (bodyText = rawBody) => {
      const res = await activeServer.handleMcp(ctx, new Request(request.url, { method: request.method, headers: request.headers, body: bodyText }));
      return res.status === 401 ? unauthorizedResponse(activeServer, request) : res;
    };
    if (!hasApps || (!rawBody.includes("resources/") && !rawBody.includes("initialize") && !rawBody.includes("server/discover") && !rawBody.includes("tools/list"))) {
      return forward();
    }

    let parsed: unknown;
    try { parsed = JSON.parse(rawBody); } catch { return forward(); }

    const headerVersion = request.headers.get("MCP-Protocol-Version");
    const isModern = (isObj(parsed) && metaOf(parsed)?.[`${META_PREFIX}protocolVersion`] !== undefined) || (headerVersion !== null && MODERN_PROTOCOL_VERSIONS.includes(headerVersion));
    const checkOrigin = () => {
      const origin = request.headers.get("Origin");
      return origin && !activeServer.options.allowedOrigins?.includes(origin) ? rpcErr(null, -32000, "Origin not allowed", 403) : null;
    };

    if (Array.isArray(parsed) && parsed.some(isResourceMethod)) {
      if (headerVersion && headerVersion !== "2025-03-26") return forward();
      const badOrigin = checkOrigin();
      if (badOrigin) return badOrigin;
      const user = await activeServer.authenticate(ctx, request);
      if (!user) return unauthorizedResponse(activeServer, request);

      const nonResource: Array<{ idx: number; item: unknown }> = [];
      const results = new Map<number, unknown>();
      for (const [idx, item] of parsed.entries()) {
        if (isResourceMethod(item)) {
          const res = await handleResourceRequest(ctx, activeServer, request, item, user, false);
          if (res.status === 403 || res.status === 400) return applyMcpCors(activeServer, request, res);
          if (res.status !== 202) results.set(idx, await res.json());
        } else {
          nonResource.push({ idx, item });
        }
      }
      if (nonResource.length > 0) {
        const methodsById = new Map<string | number, string>();
        for (const { item } of nonResource) {
          if (isObj(item) && typeof item.method === "string" && (typeof item.id === "string" || typeof item.id === "number")) methodsById.set(item.id, item.method);
        }
        const batchRes = await forward(JSON.stringify(nonResource.map((x) => x.item)));
        if (batchRes.status !== 200) return batchRes;
        const enriched = enrichRpcPayload(await batchRes.json(), methodsById, config.toolMeta);
        const items = Array.isArray(enriched) ? enriched : [enriched];
        const byId = new Map(items.filter((r): r is Record<string, unknown> => isObj(r) && (typeof r.id === "string" || typeof r.id === "number")).map((r) => [r.id as string | number, r]));
        let cursor = 0;
        for (const { idx, item } of nonResource) {
          if (isObj(item) && (typeof item.id === "string" || typeof item.id === "number") && byId.has(item.id)) results.set(idx, byId.get(item.id));
          else if (cursor < items.length) results.set(idx, items[cursor++]);
        }
      }
      const ordered = [...results.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      return applyMcpCors(activeServer, request, ordered.length ? jsonRes(ordered, 200) : new Response(null, { status: 202 }));
    }

    if (isResourceMethod(parsed)) {
      const badOrigin = checkOrigin();
      if (badOrigin) return badOrigin;
      const user = await activeServer.authenticate(ctx, request);
      if (!user) return unauthorizedResponse(activeServer, request);
      return applyMcpCors(activeServer, request, await handleResourceRequest(ctx, activeServer, request, parsed, user, isModern));
    }

    const methodsById = new Map<string | number, string>();
    for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
      if (isObj(msg) && typeof msg.method === "string" && (typeof msg.id === "string" || typeof msg.id === "number") && (msg.method === "initialize" || msg.method === "server/discover" || msg.method === "tools/list")) {
        methodsById.set(msg.id, msg.method);
      }
    }
    const response = await forward();
    if (!methodsById.size || response.status !== 200 || !(response.headers.get("Content-Type") ?? "").includes("application/json")) return response;
    try {
      return new Response(JSON.stringify(enrichRpcPayload(await response.json(), methodsById, config.toolMeta)), { status: response.status, headers: response.headers });
    } catch {
      return response;
    }
  });

  const proxyHttp = Object.create(http) as HttpRouter;
  proxyHttp.route = (spec: Parameters<HttpRouter["route"]>[0]) => {
    if ("path" in spec && spec.path === server.path && spec.method === "POST") {
      http.route({ path: spec.path, method: "POST", handler: wrappedPostHandler });
      return;
    }
    if ("path" in spec && config.resolveServer) {
      const path = spec.path;
      const method = spec.method;
      if (method === "GET" && (path === `/.well-known/oauth-protected-resource${server.path}` || path === "/.well-known/oauth-protected-resource")) {
        http.route({
          path,
          method,
          handler: httpActionGeneric(async (_ctx, request) =>
            jsonRes((await resolveServer(request)).protectedResourceMetadata(), 200, PUBLIC_OAUTH_CORS),
          ),
        });
        return;
      }
      if (method === "GET" && path === "/.well-known/oauth-authorization-server") {
        http.route({
          path,
          method,
          handler: httpActionGeneric(async (_ctx, request) =>
            jsonRes((await resolveServer(request)).authorizationServerMetadata(), 200, PUBLIC_OAUTH_CORS),
          ),
        });
        return;
      }
      const fallback = (spec.handler as unknown as { invokeHttpAction?: HttpActionInvoker }).invokeHttpAction;
      if (fallback) {
        http.route({
          path,
          method,
          handler: httpActionGeneric(async (_ctx, request) => {
            const activeServer = await resolveServer(request);
            const invoke = activeServer === server ? fallback : getServerRouteInvoker(activeServer, method, path) ?? fallback;
            return invoke(request);
          }),
        });
        return;
      }
    }
    http.route(spec);
  };
  server.registerRoutes(proxyHttp);

  const asmHandler = httpActionGeneric(async (_ctx, request) =>
    jsonRes((await resolveServer(request)).authorizationServerMetadata(), 200, PUBLIC_OAUTH_CORS),
  );
  const preflightHandler = httpActionGeneric(
    async () => new Response(null, { status: 204, headers: PUBLIC_OAUTH_CORS }),
  );
  for (const path of [
    `/.well-known/oauth-authorization-server${server.path}`,
    "/.well-known/openid-configuration",
    `/.well-known/openid-configuration${server.path}`,
  ]) {
    http.route({ path, method: "GET", handler: asmHandler });
    http.route({ path, method: "OPTIONS", handler: preflightHandler });
  }
}
