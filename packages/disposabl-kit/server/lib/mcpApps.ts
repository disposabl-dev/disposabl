import { MODERN_PROTOCOL_VERSIONS, type McpServer, type McpUser, type ToolCtx } from "@convex-dev/mcp";
import type { registerStaticRoutes } from "@convex-dev/static-hosting";
import { httpActionGeneric, type HttpRouter } from "convex/server";
import type { McpUiCsp, McpUiMeta } from "./functions";

export const MCP_APP_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_LEGACY_URI_KEY = "ui/resourceUri";
export const MCP_APP_ASSET_PREFIX = "/_mcp-apps/";

const META_PREFIX = "io.modelcontextprotocol/";
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const RESOURCE_NOT_FOUND = -32002;
const RESOURCES_LIST_TTL_MS = 5 * 60_000;
const TARGET_PATH_RE = /^[a-z0-9][a-z0-9/_-]*$/i;
const UI_HTML_CACHE_MAX = 16;

export type StaticHostingLike = Parameters<typeof registerStaticRoutes>[1];

export type ResolvedMcpUiToolMeta = {
  resourceUri: string;
  visibility?: Array<"model" | "app">;
};

export type ResolvedMcpUiResource = {
  name: string;
  target: string;
  exportName?: string;
  primaryTool: string;
  uri: string;
  assetPath: string;
  title: string;
  description: string;
  scopes: string[];
  csp?: McpUiCsp;
  prefersBorder?: boolean;
};

export type McpUiHtmlLoader = (
  ctx: ToolCtx,
  resource: ResolvedMcpUiResource,
) => Promise<string | null>;

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app";
const humanize = (s: string) => s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const toKebab = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2").replace(/_+/g, "-").toLowerCase();

export function normalizeUiTarget(raw: string): { slug: string; target: string } {
  const target = raw
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");

  if (!target || target.includes("..") || !TARGET_PATH_RE.test(target)) {
    throw new Error(
      `Invalid MCP App UI target "${raw}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`,
    );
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
  if (!a) return b;
  if (!b) return a;
  const out: McpUiCsp = {};
  for (const key of ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"] as const) {
    const merged = [...new Set([...(a[key] ?? []), ...(b[key] ?? [])])];
    if (merged.length) out[key] = merged;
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

    toolMeta.set(binding.toolName, {
      resourceUri: uri,
      ...(config.visibility?.length ? { visibility: config.visibility } : {}),
    });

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
        name,
        target,
        ...(config.export ? { exportName: config.export } : {}),
        primaryTool: binding.toolName,
        uri,
        assetPath: `${MCP_APP_ASSET_PREFIX}${name}.html`,
        title: config.title ?? humanize(name),
        description: config.description ?? binding.description,
        scopes: [binding.scope],
        ...(config.csp ? { csp: config.csp } : {}),
        ...(config.prefersBorder !== undefined ? { prefersBorder: config.prefersBorder } : {}),
      });
    }
  }
  return { toolMeta, resources };
}

export function createStaticHostingUiLoader(hosting: StaticHostingLike): McpUiHtmlLoader {
  const cache = new Map<string, string>();
  return async (ctx, resource) => {
    const asset = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path: resource.assetPath,
      spaFallback: false,
    });
    if (!asset?.storageUrl) return null;
    if (asset.etag) {
      const cached = cache.get(asset.etag);
      if (cached !== undefined) return cached;
    }
    const response = await fetch(asset.storageUrl);
    if (!response.ok) return null;
    const html = await response.text();
    if (asset.etag) {
      if (cache.size >= UI_HTML_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(asset.etag, html);
    }
    return html;
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isResourceMethod = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && v.jsonrpc === "2.0" && (v.method === "resources/list" || v.method === "resources/read");
const metaOf = (msg: Record<string, unknown>) => (isObj(msg.params) && isObj(msg.params._meta) ? msg.params._meta : undefined);
const jsonRes = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

function decodeHeaderValue(value: string | null): string | null {
  if (value === null) return null;
  const m = value.match(/^=\?base64\?(.*)\?=$/);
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
    response.headers.set(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID",
    );
    response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
  }
  return response;
}

function unauthorizedResponse(server: McpServer, request: Request): Response {
  const params = [`resource_metadata="${server.siteUrl}/.well-known/oauth-protected-resource${server.path}"`];
  const hasAuth = Boolean(request.headers.get("Authorization"));
  if (hasAuth) params.push('error="invalid_token"');
  const scopes = Object.keys(server.options.scopes ?? {});
  if (scopes.length) params.push(`scope="${scopes.join(" ")}"`);
  return applyMcpCors(
    server,
    request,
    jsonRes({ error: hasAuth ? "invalid_token" : "unauthorized" }, 401, {
      "WWW-Authenticate": `Bearer ${params.join(", ")}`,
    }),
  );
}

function resourceUiMeta(r: ResolvedMcpUiResource): Record<string, unknown> | undefined {
  const ui: Record<string, unknown> = {
    ...(r.csp ? { csp: r.csp } : {}),
    ...(r.prefersBorder !== undefined ? { prefersBorder: r.prefersBorder } : {}),
  };
  return Object.keys(ui).length ? { ui } : undefined;
}

const resourceVisible = (r: ResolvedMcpUiResource, user: McpUser) =>
  r.scopes.length === 0 || r.scopes.some((s) => user.scopes.includes(s));

function enrichRpcPayload(
  payload: unknown,
  methodsById: Map<string | number, string>,
  toolMeta: Map<string, ResolvedMcpUiToolMeta>,
): unknown {
  if (Array.isArray(payload)) return payload.map((item) => enrichRpcPayload(item, methodsById, toolMeta));
  if (!isObj(payload) || !isObj(payload.result)) return payload;
  const method = typeof payload.id === "string" || typeof payload.id === "number" ? methodsById.get(payload.id) : undefined;
  if (!method) return payload;

  if (method === "initialize" || method === "server/discover") {
    const caps = isObj(payload.result.capabilities) ? { ...payload.result.capabilities } : {};
    const existing = isObj(caps.extensions) ? { ...caps.extensions } : {};
    return {
      ...payload,
      result: {
        ...payload.result,
        capabilities: {
          ...caps,
          resources: { listChanged: false },
          extensions: { ...existing, [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] } },
        },
      },
    };
  }

  if (method === "tools/list" && Array.isArray(payload.result.tools)) {
    return {
      ...payload,
      result: {
        ...payload.result,
        tools: payload.result.tools.map((entry) => {
          if (!isObj(entry) || typeof entry.name !== "string") return entry;
          const ui = toolMeta.get(entry.name);
          if (!ui) return entry;
          return {
            ...entry,
            _meta: {
              ...(isObj(entry._meta) ? entry._meta : {}),
              [MCP_APP_LEGACY_URI_KEY]: ui.resourceUri,
              ui: { resourceUri: ui.resourceUri, ...(ui.visibility ? { visibility: ui.visibility } : {}) },
            },
          };
        }),
      },
    };
  }
  return payload;
}

export function registerMcpRoutesWithApps(
  http: HttpRouter,
  server: McpServer,
  config: {
    toolMeta: Map<string, ResolvedMcpUiToolMeta>;
    resources: Map<string, ResolvedMcpUiResource>;
    readHtml?: McpUiHtmlLoader;
  },
) {
  if (config.resources.size === 0) {
    server.registerRoutes(http);
    return;
  }

  const serverInfo = {
    name: server.options.name,
    version: server.options.version,
    ...(server.options.title ? { title: server.options.title } : {}),
  };

  const handleResourceRequest = async (
    ctx: ToolCtx,
    request: Request,
    body: Record<string, unknown>,
    user: McpUser,
    isModern: boolean,
  ): Promise<Response> => {
    const method = body.method as string;
    const id = body.id;
    if (id === undefined) return new Response(null, { status: 202 });
    if (typeof id !== "string" && typeof id !== "number") {
      return jsonRes({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
    }

    const params = isObj(body.params) ? body.params : {};
    if (isModern) {
      const meta = metaOf(body) ?? {};
      const version = meta[`${META_PREFIX}protocolVersion`];
      if (typeof version !== "string" || !isObj(meta[`${META_PREFIX}clientCapabilities`])) {
        return jsonRes(
          { jsonrpc: "2.0", id, error: { code: -32602, message: `Missing _meta["${META_PREFIX}protocolVersion"] or _meta["${META_PREFIX}clientCapabilities"]` } },
          400,
        );
      }
      if (!MODERN_PROTOCOL_VERSIONS.includes(version)) {
        return jsonRes({ jsonrpc: "2.0", id, error: { code: UNSUPPORTED_PROTOCOL_VERSION, message: "Unsupported protocol version" } }, 400);
      }
      const mismatch = (msg: string) => jsonRes({ jsonrpc: "2.0", id, error: { code: HEADER_MISMATCH, message: `Header mismatch: ${msg}` } }, 400);
      if (request.headers.get("MCP-Protocol-Version") !== version) return mismatch("MCP-Protocol-Version mismatch");
      if (request.headers.get("Mcp-Method") !== method) return mismatch("Mcp-Method mismatch");
      if (method === "resources/read" && decodeHeaderValue(request.headers.get("Mcp-Name")) !== params.uri) {
        return mismatch("Mcp-Name does not match the request body");
      }
    }

    const ok = (value: Record<string, unknown>) =>
      jsonRes(
        {
          jsonrpc: "2.0",
          id,
          result: isModern ? { resultType: "complete", ...value, _meta: { [`${META_PREFIX}serverInfo`]: serverInfo } } : value,
        },
        200,
      );

    if (method === "resources/list") {
      const visible = [...config.resources.values()]
        .filter((r) => resourceVisible(r, user))
        .map((r) => {
          const meta = resourceUiMeta(r);
          return { uri: r.uri, name: r.name, title: r.title, description: r.description, mimeType: MCP_APP_MIME_TYPE, ...(meta ? { _meta: meta } : {}) };
        });
      return ok(isModern ? { resources: visible, ttlMs: RESOURCES_LIST_TTL_MS, cacheScope: "private" } : { resources: visible });
    }

    const uri = typeof params.uri === "string" ? params.uri : "";
    const resource = config.resources.get(uri);
    if (!resource) return jsonRes({ jsonrpc: "2.0", id, error: { code: RESOURCE_NOT_FOUND, message: `Resource not found: ${uri}` } }, 200);
    if (!resourceVisible(resource, user)) {
      return jsonRes({ error: "insufficient_scope" }, 403, {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${resource.scopes[0] ?? ""}", resource_metadata="${server.siteUrl}/.well-known/oauth-protected-resource${server.path}"`,
      });
    }
    const html = config.readHtml ? await config.readHtml(ctx, resource) : null;
    if (!html) {
      const message = config.readHtml
        ? `UI bundle not built or deployed yet for ${uri} (${resource.assetPath}).`
        : `MCP App UI hosting is not configured for ${uri}. Pass \`hosting: components.staticHosting\` to createPlatforms.`;
      return jsonRes({ jsonrpc: "2.0", id, error: { code: RESOURCE_NOT_FOUND, message } }, 200);
    }
    const meta = resourceUiMeta(resource);
    return ok({ contents: [{ uri: resource.uri, mimeType: MCP_APP_MIME_TYPE, text: html, ...(meta ? { _meta: meta } : {}) }] });
  };

  const wrappedPostHandler = httpActionGeneric(async (ctx, request) => {
    const rawBody = await request.text();
    const forward = (bodyText = rawBody) =>
      server.handleMcp(ctx, new Request(request.url, { method: request.method, headers: request.headers, body: bodyText }));

    // Fast path: skip JSON parsing entirely when body cannot contain resource or enrichable methods.
    if (
      !rawBody.includes("resources/") &&
      !rawBody.includes("initialize") &&
      !rawBody.includes("server/discover") &&
      !rawBody.includes("tools/list")
    ) {
      return forward();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return forward();
    }

    const headerVersion = request.headers.get("MCP-Protocol-Version");
    const metaVersion = isObj(parsed) ? metaOf(parsed)?.[`${META_PREFIX}protocolVersion`] : undefined;
    const isModern = metaVersion !== undefined || (headerVersion !== null && MODERN_PROTOCOL_VERSIONS.includes(headerVersion));

    const checkOrigin = () => {
      const origin = request.headers.get("Origin");
      return origin && !server.options.allowedOrigins?.includes(origin)
        ? jsonRes({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, 403)
        : null;
    };

    if (Array.isArray(parsed) && parsed.some(isResourceMethod)) {
      if (headerVersion && headerVersion !== "2025-03-26") return forward();
      const badOrigin = checkOrigin();
      if (badOrigin) return badOrigin;
      const user = await server.authenticate(ctx, request);
      if (!user) return unauthorizedResponse(server, request);

      // Batch all non-resource items into ONE handleMcp call instead of N serial authenticate() calls.
      const nonResource: Array<{ idx: number; item: unknown }> = [];
      const results = new Map<number, unknown>();

      for (const [idx, item] of parsed.entries()) {
        if (isResourceMethod(item)) {
          const res = await handleResourceRequest(ctx, request, item, user, false);
          if (res.status === 403 || res.status === 400) return applyMcpCors(server, request, res);
          if (res.status !== 202) results.set(idx, await res.json());
        } else {
          nonResource.push({ idx, item });
        }
      }

      if (nonResource.length > 0) {
        const methodsById = new Map<string | number, string>();
        for (const { item } of nonResource) {
          if (isObj(item) && typeof item.method === "string" && (typeof item.id === "string" || typeof item.id === "number")) {
            methodsById.set(item.id, item.method);
          }
        }
        const batchRes = await forward(JSON.stringify(nonResource.map((x) => x.item)));
        if (batchRes.status !== 200) return batchRes;
        const batchJson = await batchRes.json();
        const enriched = enrichRpcPayload(batchJson, methodsById, config.toolMeta);
        const items = Array.isArray(enriched) ? enriched : [enriched];
        const byId = new Map<string | number, unknown>();
        for (const r of items) {
          if (isObj(r) && (typeof r.id === "string" || typeof r.id === "number")) byId.set(r.id, r);
        }
        let cursor = 0;
        for (const { idx, item } of nonResource) {
          if (isObj(item) && (typeof item.id === "string" || typeof item.id === "number") && byId.has(item.id)) {
            results.set(idx, byId.get(item.id));
          } else if (cursor < items.length) {
            results.set(idx, items[cursor++]);
          }
        }
      }

      const ordered = [...results.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
      return applyMcpCors(server, request, ordered.length ? jsonRes(ordered, 200) : new Response(null, { status: 202 }));
    }

    if (isResourceMethod(parsed)) {
      const badOrigin = checkOrigin();
      if (badOrigin) return badOrigin;
      const user = await server.authenticate(ctx, request);
      if (!user) return unauthorizedResponse(server, request);
      return applyMcpCors(server, request, await handleResourceRequest(ctx, request, parsed, user, isModern));
    }

    const methodsById = new Map<string | number, string>();
    for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
      if (
        isObj(msg) &&
        typeof msg.method === "string" &&
        (typeof msg.id === "string" || typeof msg.id === "number") &&
        (msg.method === "initialize" || msg.method === "server/discover" || msg.method === "tools/list")
      ) {
        methodsById.set(msg.id, msg.method);
      }
    }

    const response = await forward();
    if (!methodsById.size || response.status !== 200 || !(response.headers.get("Content-Type") ?? "").includes("application/json")) {
      return response;
    }

    try {
      const enriched = enrichRpcPayload(await response.json(), methodsById, config.toolMeta);
      return new Response(JSON.stringify(enriched), { status: response.status, headers: response.headers });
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
    http.route(spec);
  };
  server.registerRoutes(proxyHttp);
}
