import { getAuthUserId } from "@convex-dev/auth/server";
import { checkValue, McpServer, tool, type McpServerOptions, type ToolCtx } from "@convex-dev/mcp";
import { httpActionGeneric, makeFunctionReference, type FunctionType, type HttpRouter } from "convex/server";
import { ConvexError, convexToJson, v, type Value } from "convex/values";
import { exposed } from "./functions";
import {
  buildMcpAppRegistry,
  createStaticHostingUiLoader,
  registerMcpRoutesWithApps,
  type McpUiHtmlLoader,
  type StaticHostingLike,
} from "./mcpApps";

type Modules = Record<string, Record<string, unknown>>;

function operations(modules: Modules) {
  return Object.entries(modules).flatMap(([module, exports]) =>
    Object.entries(exports).flatMap(([name, fn]) => {
      const definition = exposed.get(fn as object);
      if (!definition?.platforms) return [];
      const { platforms, kind, destructive = false, ui } = definition;
      const { userId, ...args } = definition.args;
      const id = `${module}:${name}`;
      if (userId?.kind !== "id" || userId.tableName !== "users" || userId.isOptional !== "required") {
        throw new Error(`${id} requires userId: v.id("users")`);
      }
      const path = [module.replace(/(^|\/)internal$/, ""), name].filter(Boolean).join("/");
      return [
        {
          id,
          kind,
          args,
          path,
          destructive,
          api: platforms === true || platforms.api === true,
          mcp: platforms === true || platforms.mcp === true,
          ui,
          name: path.replaceAll("/", "_"),
          description: definition.description?.trim() || path,
          returns: definition.returns,
        },
      ];
    }),
  );
}

type Operation = ReturnType<typeof operations>[number];

function invoke(ctx: ToolCtx, op: Operation, args: Record<string, Value>, userId: string) {
  // Convex handles the wire format. Only the verified credential supplies userId.
  const input = { ...args, userId };
  const ref = <T extends FunctionType>() => makeFunctionReference<T, typeof input, Value>(op.id);
  switch (op.kind) {
    case "query":
      return ctx.runQuery(ref<"query">(), input);
    case "mutation":
      return ctx.runMutation(ref<"mutation">(), input);
    case "action":
      return ctx.runAction(ref<"action">(), input);
  }
}

async function readArgs(request: Request, op: Operation): Promise<unknown> {
  if (request.method !== "GET") {
    const body = await request.text();
    return body === "" ? {} : JSON.parse(body);
  }
  const params = new URL(request.url).searchParams;
  if (params.has("args")) {
    if (params.size !== 1) throw new Error("Ambiguous arguments");
    return JSON.parse(params.get("args")!);
  }
  const fields = Object.fromEntries(params);
  if (Object.keys(fields).length !== params.size) throw new Error("Duplicate argument");
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      // Keep text such as "123" intact when the validator accepts a string.
      const field = op.args[key];
      return [key, !field || checkValue(field, value).ok ? value : JSON.parse(value)];
    }),
  );
}

function apiHandler(server: McpServer, op: Operation) {
  return httpActionGeneric(async (ctx, request) => {
    const user = await server.authenticate(ctx, request);
    if (!user || user.clientId !== undefined) {
      return Response.json(
        { error: "Unauthorized" },
        {
          status: 401,
          headers: { "WWW-Authenticate": "Bearer" },
        },
      );
    }
    if (!user.scopes.includes(op.name)) {
      return Response.json({ error: "Insufficient scope" }, { status: 403 });
    }
    let raw: unknown;
    try {
      raw = await readArgs(request, op);
    } catch {
      return Response.json({ error: "Invalid JSON arguments" }, { status: 400 });
    }
    const input = checkValue(v.object(op.args), raw);
    if (!input.ok) return Response.json({ error: input.error }, { status: 400 });
    try {
      const result = await invoke(ctx, op, input.value as Record<string, Value>, user.userId);
      return Response.json(convexToJson(result), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") {
        return Response.json({ error: error.data }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      throw error;
    }
  });
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomApiKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return `mcp_sk_${btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export const DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS = [
  "claude.ai",
  "chatgpt.com",
  "vscode.dev",
] as const;

const CONVEX_SITE_HOST_RE = /\.convex\.site$/i;

function normalizeOrigin(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    return new URL(trimmed).origin;
  } catch {
    return undefined;
  }
}

function readEnv(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

export function resolvePlatformSiteUrl(explicitSiteUrl?: string): string | undefined {
  const explicit = normalizeOrigin(explicitSiteUrl);
  const publicEnv = normalizeOrigin(readEnv("DISPOSABL_SITE_URL"));
  const fallback = normalizeOrigin(readEnv("CONVEX_SITE_URL"));
  if (explicit && !CONVEX_SITE_HOST_RE.test(new URL(explicit).hostname)) return explicit;
  if (publicEnv) return publicEnv;
  return explicit ?? fallback;
}

export function resolvePlatformConsentUrl(consentUrl: string | undefined, siteUrl: string | undefined): string {
  if (consentUrl) {
    try {
      const parsed = new URL(consentUrl);
      if (siteUrl && CONVEX_SITE_HOST_RE.test(parsed.hostname) && !CONVEX_SITE_HOST_RE.test(new URL(siteUrl).hostname)) {
        return new URL(parsed.pathname + parsed.search + parsed.hash, siteUrl).href;
      }
      return consentUrl;
    } catch {
      return consentUrl;
    }
  }
  if (!siteUrl) {
    throw new Error("createPlatforms: set `consentUrl`, `siteUrl`, or DISPOSABL_SITE_URL/CONVEX_SITE_URL");
  }
  return new URL("/connect", siteUrl).href;
}

export type CreatePlatformsOptions = Pick<
  McpServerOptions,
  "name" | "version" | "siteUrl" | "clientMetadataDocumentHosts"
> & {
  /** Consent page URL. Defaults to `${siteUrl}/connect`; `.convex.site` origins are rewritten to `siteUrl` when a branded domain is configured. */
  consentUrl?: string;
  /** Static hosting component used to serve built MCP App HTML bundles from `/_mcp-apps/<name>.html`. */
  hosting?: StaticHostingLike;
  /** Optional custom loader for MCP App HTML bundles (overrides `hosting`; useful in tests). */
  readUiHtml?: McpUiHtmlLoader;
};

export function createPlatforms(
  component: McpServer["component"],
  modules: Modules,
  options: CreatePlatformsOptions,
) {
  const {
    hosting,
    readUiHtml,
    clientMetadataDocumentHosts,
    siteUrl: rawSiteUrl,
    consentUrl: rawConsentUrl,
    ...mcpOptions
  } = options;
  const siteUrl = resolvePlatformSiteUrl(rawSiteUrl);
  const consentUrl = resolvePlatformConsentUrl(rawConsentUrl, siteUrl);
  const resolvedCimdHosts = [...new Set(clientMetadataDocumentHosts ?? DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS)];
  const allowedOrigins = [...new Set([new URL(consentUrl).origin, ...(siteUrl ? [new URL(siteUrl).origin] : [])])];
  const resolvedMcpOptions = {
    ...mcpOptions,
    ...(siteUrl ? { siteUrl } : {}),
    consentUrl,
    ...(resolvedCimdHosts.length ? { clientMetadataDocumentHosts: resolvedCimdHosts } : {}),
  };
  const all = operations(modules);
  const tools: McpServerOptions["tools"] = {};
  const scopes: Record<string, string> = {};
  const keyScopes: Record<string, string> = {};
  const uiBindings: Array<{
    toolName: string;
    scope: string;
    description: string;
    ui: NonNullable<Operation["ui"]>;
  }> = [];
  for (const op of all) {
    if (Object.hasOwn(keyScopes, op.name)) throw new Error(`Duplicate platform name: ${op.name}`);
    keyScopes[op.name] = op.destructive ? `${op.description} (destructive)` : op.description;
    if (!op.mcp) continue;
    scopes[op.name] = keyScopes[op.name];
    tools[op.name] = tool({
      args: op.args,
      returns: op.returns,
      scope: op.name,
      description: op.description,
      annotations: { readOnlyHint: op.kind === "query" && !op.destructive, destructiveHint: op.destructive },
      handler: (ctx, args, user) => invoke(ctx, op, args, user.userId),
    });
    if (op.ui) {
      uiBindings.push({ toolName: op.name, scope: op.name, description: op.description, ui: op.ui });
    }
  }

  const mcpApps = buildMcpAppRegistry(resolvedMcpOptions.name, uiBindings);
  const uiHtmlLoader = readUiHtml ?? (hosting ? createStaticHostingUiLoader(hosting) : undefined);

  const server = new McpServer(component, {
    ...resolvedMcpOptions,
    tools,
    scopes,
    allowedOrigins,
  });
  // Personal keys may also grant API-only operations. Never advertise those to OAuth clients.
  const keys = new McpServer(component, { ...resolvedMcpOptions, tools: {}, scopes: keyScopes });
  const allKeyScopes = Object.keys(keyScopes);
  // The plugin types only auth, but passes the full Convex context including runQuery.
  const auth = {
    getUserId: (ctx: Pick<ToolCtx, "auth">) => getAuthUserId(ctx as Parameters<typeof getAuthUserId>[0]),
  };
  const createUserApiKey = async (
    ctx: Pick<ToolCtx, "runMutation">,
    args: { userId: string; name: string; scopes?: string[] },
  ) => {
    const name = args.name.trim().slice(0, 100) || "API key";
    const granted = args.scopes ?? allKeyScopes;
    if (granted.some((scope) => !Object.hasOwn(keyScopes, scope))) {
      throw new ConvexError("Unknown scope");
    }
    const apiKey = randomApiKey();
    const id = await ctx.runMutation(component.grants.createApiKey, {
      userId: args.userId,
      name,
      scopes: granted,
      resource: keys.resource,
      hash: await sha256Hex(apiKey),
    });
    return { id, apiKey, origin: keys.siteUrl, url: keys.resource };
  };
  const revokeUserApiKeysByName = async (
    ctx: Pick<ToolCtx, "runQuery" | "runMutation">,
    args: { userId: string; name: string },
  ) => {
    const grants = await ctx.runQuery(component.grants.list, { userId: args.userId });
    let revoked = 0;
    for (const grant of grants) {
      if (grant.kind !== "apiKey" || grant.name !== args.name) continue;
      if (await ctx.runMutation(component.grants.revoke, { userId: args.userId, grantId: grant._id })) {
        revoked++;
      }
    }
    return revoked;
  };
  return {
    api: { ...server.api(auth), createApiKey: keys.api(auth).createApiKey },
    createUserApiKey,
    revokeUserApiKeysByName,
    mcpApps,
    registerRoutes: (http: HttpRouter) => {
      registerMcpRoutesWithApps(http, server, {
        toolMeta: mcpApps.toolMeta,
        resources: mcpApps.resources,
        readHtml: uiHtmlLoader,
      });
      for (const op of all) {
        if (!op.api) continue;
        http.route({
          path: `/api/${op.path}`,
          method: op.destructive ? "DELETE" : op.kind === "query" ? "GET" : "POST",
          handler: apiHandler(server, op),
        });
      }
    },
  };
}
