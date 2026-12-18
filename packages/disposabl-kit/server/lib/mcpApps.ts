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

function slugifyServerName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "app";
}

function humanizeResourceName(name: string): string {
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function toKebab(segment: string): string {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/_+/g, "-")
    .toLowerCase();
}

export function normalizeUiTarget(raw: string): { slug: string; target: string } {
  const trimmed = raw
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/(\.web)?\.(tsx|ts|jsx|js|html)$/i, "");

  if (!trimmed || trimmed.includes("..") || !TARGET_PATH_RE.test(trimmed)) {
    throw new Error(
      `Invalid MCP App UI target "${raw}". Use a relative component path under apps/app/ (e.g. "components/apps/AppsListView").`,
    );
  }

  const parts = trimmed
    .replace(/^components\//i, "")
    .split("/")
    .filter(Boolean)
    .map(toKebab);

  // Deduplicate repeated folder prefix (e.g. apps/AppsListView -> apps-list-view)
  const deduped: string[] = [];
  for (const part of parts) {
    const prev = deduped[deduped.length - 1];
    if (prev && (part === prev || part.startsWith(`${prev}-`))) {
      deduped[deduped.length - 1] = part;
    } else {
      deduped.push(part);
    }
  }

  const slug = deduped.join("-").replace(/-+/g, "-");
  return { slug, target: trimmed };
}

export function normalizeResourceName(raw: string): string {
  return normalizeUiTarget(raw).slug;
}

export function buildMcpAppRegistry(
  serverName: string,
  bindings: ReadonlyArray<{
    toolName: string;
    scope: string;
    description: string;
    ui: string | McpUiMeta;
  }>,
): {
  toolMeta: Map<string, ResolvedMcpUiToolMeta>;
  resources: Map<string, ResolvedMcpUiResource>;
} {
  const host = slugifyServerName(serverName);
  const toolMeta = new Map<string, ResolvedMcpUiToolMeta>();
  const resources = new Map<string, ResolvedMcpUiResource>();

  for (const binding of bindings) {
    const config: McpUiMeta =
      typeof binding.ui === "string" ? { component: binding.ui } : binding.ui;
    const rawTarget = config.component ?? config.resource;
    if (!rawTarget) {
      throw new Error(`MCP tool "${binding.toolName}" has ui metadata without a component path.`);
    }
    const { slug: name, target } = normalizeUiTarget(rawTarget);
    const uri = `ui://${host}/${name}.html`;
    const assetPath = `${MCP_APP_ASSET_PREFIX}${name}.html`;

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
        assetPath,
        title: config.title ?? humanizeResourceName(name),
        description: config.description ?? binding.description,
        scopes: [binding.scope],
        ...(config.csp ? { csp: config.csp } : {}),
        ...(config.prefersBorder !== undefined ? { prefersBorder: config.prefersBorder } : {}),
      });
    }
  }

  return { toolMeta, resources };
}

function mergeCsp(a?: McpUiCsp, b?: McpUiCsp): McpUiCsp | undefined {
  if (!a) return b;
  if (!b) return a;
  const mergeList = (x?: string[], y?: string[]) => {
    const merged = [...new Set([...(x ?? []), ...(y ?? [])])];
    return merged.length ? merged : undefined;
  };
  return {
    ...(mergeList(a.connectDomains, b.connectDomains) ? { connectDomains: mergeList(a.connectDomains, b.connectDomains) } : {}),
    ...(mergeList(a.resourceDomains, b.resourceDomains) ? { resourceDomains: mergeList(a.resourceDomains, b.resourceDomains) } : {}),
    ...(mergeList(a.frameDomains, b.frameDomains) ? { frameDomains: mergeList(a.frameDomains, b.frameDomains) } : {}),
    ...(mergeList(a.baseUriDomains, b.baseUriDomains) ? { baseUriDomains: mergeList(a.baseUriDomains, b.baseUriDomains) } : {}),
  };
}

export function createStaticHostingUiLoader(hosting: StaticHostingLike): McpUiHtmlLoader {
  return async (ctx, resource) => {
    const asset = await ctx.runQuery(hosting.lib.resolveAssetForHttp, {
      path: resource.assetPath,
      spaFallback: false,
    });
    if (!asset?.storageUrl) return null;
    const response = await fetch(asset.storageUrl);
    return response.ok ? await response.text() : null;
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metaOf(message: Record<string, unknown>) {
  const params = message.params;
  if (!isObject(params) || !isObject(params._meta)) return undefined;
  return params._meta;
}

function decodeHeaderValue(value: string | null): string | null {
  if (value === null) return null;
  const match = value.match(/^=\?base64\?(.*)\?=$/);
  if (!match) return value;
  try {
    const bin = atob(match[1]);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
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

function resourceUiMeta(resource: ResolvedMcpUiResource): Record<string, unknown> | undefined {
  const ui: Record<string, unknown> = {};
  if (resource.csp) ui.csp = resource.csp;
  if (resource.prefersBorder !== undefined) ui.prefersBorder = resource.prefersBorder;
  return Object.keys(ui).length ? { ui } : undefined;
}

function resourceVisible(resource: ResolvedMcpUiResource, user: McpUser): boolean {
  return resource.scopes.length === 0 || resource.scopes.some((s) => user.scopes.includes(s));
}

function enrichRpcPayload(
  payload: unknown,
  requestMethodsById: Map<string | number, string>,
  toolMeta: Map<string, ResolvedMcpUiToolMeta>,
): unknown {
  if (Array.isArray(payload)) {
    return payload.map((item) => enrichRpcPayload(item, requestMethodsById, toolMeta));
  }
  if (!isObject(payload) || !isObject(payload.result)) return payload;
  const id = payload.id;
  const method = typeof id === "string" || typeof id === "number" ? requestMethodsById.get(id) : undefined;
  if (!method) return payload;

  if (method === "initialize" || method === "server/discover") {
    const caps = isObject(payload.result.capabilities) ? { ...payload.result.capabilities } : {};
    const existingExtensions = isObject(caps.extensions) ? { ...caps.extensions } : {};
    caps.resources = { listChanged: false };
    caps.extensions = {
      ...existingExtensions,
      [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
    };
    return {
      ...payload,
      result: {
        ...payload.result,
        capabilities: caps,
      },
    };
  }

  if (method === "tools/list" && Array.isArray(payload.result.tools)) {
    const tools = payload.result.tools.map((entry) => {
      if (!isObject(entry) || typeof entry.name !== "string") return entry;
      const ui = toolMeta.get(entry.name);
      if (!ui) return entry;
      const existingMeta = isObject(entry._meta) ? { ...entry._meta } : {};
      return {
        ...entry,
        _meta: {
          ...existingMeta,
          [MCP_APP_LEGACY_URI_KEY]: ui.resourceUri,
          ui: {
            resourceUri: ui.resourceUri,
            ...(ui.visibility ? { visibility: ui.visibility } : {}),
          },
        },
      };
    });
    return {
      ...payload,
      result: {
        ...payload.result,
        tools,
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
    const id = body.id as string | number | null | undefined;
    if (id === undefined) return new Response(null, { status: 202 });
    if (typeof id !== "string" && typeof id !== "number") {
      return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, 400);
    }

    const params = isObject(body.params) ? body.params : {};

    if (isModern) {
      const meta = metaOf(body) ?? {};
      const version = meta[`${META_PREFIX}protocolVersion`];
      if (typeof version !== "string" || !isObject(meta[`${META_PREFIX}clientCapabilities`])) {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: `Missing _meta["${META_PREFIX}protocolVersion"] or _meta["${META_PREFIX}clientCapabilities"]`,
            },
          },
          400,
        );
      }
      if (!MODERN_PROTOCOL_VERSIONS.includes(version)) {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            id,
            error: { code: UNSUPPORTED_PROTOCOL_VERSION, message: "Unsupported protocol version" },
          },
          400,
        );
      }
      const mismatch = (message: string) =>
        jsonResponse({ jsonrpc: "2.0", id, error: { code: HEADER_MISMATCH, message: `Header mismatch: ${message}` } }, 400);
      if (request.headers.get("MCP-Protocol-Version") !== version) {
        return mismatch("MCP-Protocol-Version mismatch");
      }
      if (request.headers.get("Mcp-Method") !== method) {
        return mismatch("Mcp-Method mismatch");
      }
      if (method === "resources/read") {
        const headerName = decodeHeaderValue(request.headers.get("Mcp-Name"));
        if (headerName === null || headerName !== params.uri) {
          return mismatch("Mcp-Name does not match the request body");
        }
      }
    }

    const ok = (value: Record<string, unknown>) =>
      jsonResponse(
        {
          jsonrpc: "2.0",
          id,
          result: isModern
            ? {
                resultType: "complete",
                ...value,
                _meta: { [`${META_PREFIX}serverInfo`]: serverInfo },
              }
            : value,
        },
        200,
      );

    if (method === "resources/list") {
      const visible = [...config.resources.values()]
        .filter((resource) => resourceVisible(resource, user))
        .map((resource) => {
          const meta = resourceUiMeta(resource);
          return {
            uri: resource.uri,
            name: resource.name,
            title: resource.title,
            description: resource.description,
            mimeType: MCP_APP_MIME_TYPE,
            ...(meta ? { _meta: meta } : {}),
          };
        });
      return ok(
        isModern
          ? { resources: visible, ttlMs: RESOURCES_LIST_TTL_MS, cacheScope: "private" }
          : { resources: visible },
      );
    }

    // resources/read
    const uri = typeof params.uri === "string" ? params.uri : "";
    const resource = config.resources.get(uri);
    if (!resource) {
      return jsonResponse(
        { jsonrpc: "2.0", id, error: { code: RESOURCE_NOT_FOUND, message: `Resource not found: ${uri}` } },
        200,
      );
    }
    if (!resourceVisible(resource, user)) {
      const scope = resource.scopes[0] ?? "";
      return jsonResponse({ error: "insufficient_scope" }, 403, {
        "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${server.siteUrl}/.well-known/oauth-protected-resource${server.path}"`,
      });
    }
    if (!config.readHtml) {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: RESOURCE_NOT_FOUND,
            message: `MCP App UI hosting is not configured for ${uri}. Pass \`hosting: components.staticHosting\` to createPlatforms.`,
          },
        },
        200,
      );
    }
    const html = await config.readHtml(ctx, resource);
    if (!html) {
      return jsonResponse(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: RESOURCE_NOT_FOUND,
            message: `UI bundle not built or deployed yet for ${uri} (${resource.assetPath}).`,
          },
        },
        200,
      );
    }
    const meta = resourceUiMeta(resource);
    return ok({
      contents: [
        {
          uri: resource.uri,
          mimeType: MCP_APP_MIME_TYPE,
          text: html,
          ...(meta ? { _meta: meta } : {}),
        },
      ],
    });
  };

  const wrappedPostHandler = httpActionGeneric(async (ctx, request) => {
    const rawBody = await request.text();
    const forward = () =>
      server.handleMcp(
        ctx,
        new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: rawBody,
        }),
      );

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return forward();
    }

    const headerVersion = request.headers.get("MCP-Protocol-Version");
    const metaVersion = isObject(parsed) ? metaOf(parsed)?.[`${META_PREFIX}protocolVersion`] : undefined;
    const isModern =
      metaVersion !== undefined ||
      (headerVersion !== null && MODERN_PROTOCOL_VERSIONS.includes(headerVersion));

    if (Array.isArray(parsed)) {
      const hasResourceItem = parsed.some(
        (item) =>
          isObject(item) &&
          item.jsonrpc === "2.0" &&
          (item.method === "resources/list" || item.method === "resources/read"),
      );
      if (hasResourceItem) {
        if (headerVersion && headerVersion !== "2025-03-26") {
          return forward();
        }
        const origin = request.headers.get("Origin");
        if (origin && !server.options.allowedOrigins?.includes(origin)) {
          return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, 403);
        }
        const user = await server.authenticate(ctx, request);
        if (!user) return forward();
        const responses: unknown[] = [];
        for (const item of parsed) {
          if (
            isObject(item) &&
            item.jsonrpc === "2.0" &&
            (item.method === "resources/list" || item.method === "resources/read")
          ) {
            const res = await handleResourceRequest(ctx, request, item, user, false);
            if (res.status === 403 || res.status === 400) return applyMcpCors(server, request, res);
            if (res.status !== 202) responses.push(await res.json());
            continue;
          }
          const singleRes = await server.handleMcp(
            ctx,
            new Request(request.url, {
              method: request.method,
              headers: request.headers,
              body: JSON.stringify(item),
            }),
          );
          if (singleRes.status !== 200) return singleRes;
          const singleJson = await singleRes.json();
          const idMap = new Map<string | number, string>();
          if (
            isObject(item) &&
            typeof item.method === "string" &&
            (typeof item.id === "string" || typeof item.id === "number")
          ) {
            idMap.set(item.id, item.method);
          }
          responses.push(enrichRpcPayload(singleJson, idMap, config.toolMeta));
        }
        if (responses.length === 0) return applyMcpCors(server, request, new Response(null, { status: 202 }));
        return applyMcpCors(server, request, jsonResponse(responses, 200));
      }
    }

    if (
      isObject(parsed) &&
      parsed.jsonrpc === "2.0" &&
      (parsed.method === "resources/list" || parsed.method === "resources/read")
    ) {
      const origin = request.headers.get("Origin");
      if (origin && !server.options.allowedOrigins?.includes(origin)) {
        return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, 403);
      }
      const user = await server.authenticate(ctx, request);
      if (!user) return forward();
      const response = await handleResourceRequest(ctx, request, parsed, user, isModern);
      return applyMcpCors(server, request, response);
    }

    const messages = Array.isArray(parsed) ? parsed : [parsed];
    const requestMethodsById = new Map<string | number, string>();
    let needsEnrichment = false;
    for (const msg of messages) {
      if (
        isObject(msg) &&
        typeof msg.method === "string" &&
        (typeof msg.id === "string" || typeof msg.id === "number")
      ) {
        if (msg.method === "initialize" || msg.method === "server/discover" || msg.method === "tools/list") {
          requestMethodsById.set(msg.id, msg.method);
          needsEnrichment = true;
        }
      }
    }

    const response = await forward();
    if (!needsEnrichment || response.status !== 200) return response;
    const contentType = response.headers.get("Content-Type") ?? "";
    if (!contentType.includes("application/json")) return response;

    let responseJson: unknown;
    try {
      responseJson = await response.json();
    } catch {
      return response;
    }

    const enriched = enrichRpcPayload(responseJson, requestMethodsById, config.toolMeta);
    return new Response(JSON.stringify(enriched), {
      status: response.status,
      headers: response.headers,
    });
  });

  // Intercept only POST <mcpPath>; pass every OAuth, well-known, OPTIONS/GET/DELETE route untouched.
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
