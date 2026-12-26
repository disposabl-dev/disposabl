import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import {
  buildMcpAppRegistry,
  GATEWAY_ORIGIN_HEADER,
  GATEWAY_ORIGIN_SIG_HEADER,
  MCP_APP_EXTENSION_ID,
  MCP_APP_LEGACY_URI_KEY,
  MCP_APP_MIME_TYPE,
  normalizeResourceName,
  verifyGatewayOrigin,
} from "@disposabl/kit/server/lib/mcpApps";
import { DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS } from "@disposabl/kit/server/lib/platforms.js";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { disposablMcpUiPlugin, validateMcpUiTarget } from "@disposabl/kit/eslint-mcp-ui";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const TEST_SITE_URL = "https://some.convex.site";
const TEST_RESOURCE = `${TEST_SITE_URL}/mcp`;
const APPS_UI_URI = "ui://disposabl/apps-list-view.html";
const TEST_HTML = "<!doctype html><html><body><div id=\"root\"></div></body></html>";

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function setupMcpTest(tokensByHash: Record<string, { userId: string; scopes: string[]; grantId: string }>) {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      resolveAssetForHttp: queryGeneric({
        args: { path: v.string(), spaFallback: v.boolean() },
        handler: async (_ctx, { path }) => {
          if (path === "/_mcp-apps/apps-list-view.html") {
            return { storageUrl: "https://storage.example/_mcp-apps/apps-list-view.html" };
          }
          return null;
        },
      }),
    }),
  });
  t.registerComponent("mcp", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./tokens.ts": async () => ({
      verify: queryGeneric({
        args: { hash: v.string(), now: v.number() },
        handler: async (_ctx, { hash }) => {
          const entry = tokensByHash[hash];
          if (!entry) return null;
          return {
            userId: entry.userId,
            scopes: entry.scopes,
            grantId: entry.grantId,
            resource: TEST_RESOURCE,
            stale: false,
          };
        },
      }),
      touch: mutationGeneric({
        args: { grantId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  return t;
}

describe("MCP Apps (io.modelcontextprotocol/ui)", () => {
  const originalFetch = globalThis.fetch;
  const savedSiteUrl = process.env.CONVEX_SITE_URL;

  beforeEach(() => {
    process.env.CONVEX_SITE_URL = TEST_SITE_URL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (savedSiteUrl === undefined) delete process.env.CONVEX_SITE_URL;
    else process.env.CONVEX_SITE_URL = savedSiteUrl;
    vi.restoreAllMocks();
  });

  test("normalizeResourceName validates component paths and rejects path traversal", () => {
    expect(normalizeResourceName("components/apps/AppsListView")).toBe("apps-list-view");
    expect(normalizeResourceName("apps/AppsListView.tsx")).toBe("apps-list-view");
    expect(normalizeResourceName("apps-list")).toBe("apps-list");
    expect(() => normalizeResourceName("../secret")).toThrow(/Invalid MCP App UI target/);
    expect(() => normalizeResourceName("bad path/with spaces")).toThrow(/Invalid MCP App UI target/);
  });

  test("buildMcpAppRegistry deduplicates shared components across tools and merges scopes", () => {
    const registry = buildMcpAppRegistry("Disposabl", [
      {
        toolName: "apps_list",
        scope: "apps_list",
        description: "List apps",
        ui: { component: "components/apps/AppsListView", title: "Apps" },
      },
      {
        toolName: "apps_get",
        scope: "apps_get",
        description: "Get app",
        ui: "components/apps/AppsListView",
      },
    ]);
    expect(registry.toolMeta.get("apps_list")?.resourceUri).toBe(APPS_UI_URI);
    expect(registry.toolMeta.get("apps_get")?.resourceUri).toBe(APPS_UI_URI);
    expect(registry.resources.size).toBe(1);
    expect(registry.resources.get(APPS_UI_URI)?.scopes).toEqual(["apps_list", "apps_get"]);
  });

  test("legacy MCP handshake advertises ui extension, binds apps_list & apps_get, and serves ui:// HTML", async () => {
    const token = "mcp_sk_full_access";
    const tokenHash = await sha256Hex(token);
    const tokensByHash: Record<string, { userId: string; scopes: string[]; grantId: string }> = {};
    const t = setupMcpTest(tokensByHash);
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    tokensByHash[tokenHash] = {
      userId,
      scopes: ["apps_list", "apps_get", "apps_getBySlug", "users_profile"],
      grantId: "grant-1",
    };

    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        idempotencyKey: "mcp-snowglobe",
        name: "SnowGlobe 3D",
        platforms: ["web", "ios"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "snowglobe-3d",
          github: { owner: "disposabl-dev", installationId: "1", repoName: "snowglobe-3d", repositoryId: 1001 },
          convex: { teamId: 1, projectId: 2002, deploymentName: "snowglobe-3d", siteUrl: "https://snowglobe-3d.convex.site" },
          readyAt: Date.now(),
        },
      }),
    );

    const postMcp = (body: unknown, extraHeaders: Record<string, string> = {}) =>
      t.fetch("/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-11-25",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      });

    // 1. initialize advertises resources + io.modelcontextprotocol/ui extension
    const initRes = await postMcp({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as any;
    expect(initJson.result.capabilities.resources).toEqual({ listChanged: false });
    expect(initJson.result.capabilities.extensions[MCP_APP_EXTENSION_ID]).toEqual({
      mimeTypes: [MCP_APP_MIME_TYPE],
    });

    // 2. tools/list binds apps_list, apps_get, and apps_getBySlug to ui://disposabl/apps-list-view.html
    const toolsRes = await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(toolsRes.status).toBe(200);
    const toolsJson = (await toolsRes.json()) as any;
    const byName = new Map<string, any>(toolsJson.result.tools.map((tool: any) => [tool.name, tool]));
    expect(byName.get("apps_list")._meta).toMatchObject({
      ui: { resourceUri: APPS_UI_URI },
      [MCP_APP_LEGACY_URI_KEY]: APPS_UI_URI,
    });
    expect(byName.get("apps_get")._meta).toMatchObject({
      ui: { resourceUri: APPS_UI_URI },
      [MCP_APP_LEGACY_URI_KEY]: APPS_UI_URI,
    });
    expect(byName.get("apps_getBySlug")._meta).toMatchObject({
      ui: { resourceUri: APPS_UI_URI },
      [MCP_APP_LEGACY_URI_KEY]: APPS_UI_URI,
    });
    expect(byName.get("users_profile")._meta).toBeUndefined();

    // 3. resources/list advertises the MCP App resource with text/html;profile=mcp-app
    const listRes = await postMcp({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as any;
    expect(listJson.result.resources).toEqual([
      expect.objectContaining({
        uri: APPS_UI_URI,
        name: "apps-list-view",
        title: "Disposabl Apps",
        mimeType: MCP_APP_MIME_TYPE,
      }),
    ]);

    // 4. resources/read serves the built single-file HTML from staticHosting
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://storage.example/_mcp-apps/apps-list-view.html") {
        return new Response(TEST_HTML, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const readRes = await postMcp({
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: APPS_UI_URI },
    });
    expect(readRes.status).toBe(200);
    const readJson = (await readRes.json()) as any;
    expect(readJson.result.contents).toEqual([
      {
        uri: APPS_UI_URI,
        mimeType: MCP_APP_MIME_TYPE,
        text: TEST_HTML,
      },
    ]);

    // 5. tools/call for apps_list, apps_get, and apps_getBySlug return live data
    const callListRes = await postMcp({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "apps_list", arguments: {} },
    });
    const callListJson = (await callListRes.json()) as any;
    const listed = JSON.parse(callListJson.result.content[0].text);
    expect(listed).toHaveLength(1);
    expect(listed[0].app.slug).toBe("snowglobe-3d");

    const callGetRes = await postMcp({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "apps_get", arguments: { appId } },
    });
    const callGetJson = (await callGetRes.json()) as any;
    expect(callGetJson.result.structuredContent.slug).toBe("snowglobe-3d");

    const callSlugRes = await postMcp({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "apps_getBySlug", arguments: { slug: "snowglobe-3d" } },
    });
    const callSlugJson = (await callSlugRes.json()) as any;
    expect(callSlugJson.result.structuredContent.app.slug).toBe("snowglobe-3d");
  });

  test("modern MCP 2026-07-28 supports server/discover, resources/read header checks, and scope enforcement", async () => {
    const limitedToken = "mcp_sk_users_only";
    const appsToken = "mcp_sk_apps_only";
    const tokensByHash: Record<string, { userId: string; scopes: string[]; grantId: string }> = {};
    const t = setupMcpTest(tokensByHash);
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    tokensByHash[await sha256Hex(limitedToken)] = { userId, scopes: ["users_profile"], grantId: "g-limited" };
    tokensByHash[await sha256Hex(appsToken)] = { userId, scopes: ["apps_get"], grantId: "g-apps" };

    const modernMeta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    };

    // Unscoped token cannot see or read the apps-list UI resource
    const hiddenRes = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${limitedToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "resources/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "resources/list",
        params: { _meta: modernMeta },
      }),
    });
    expect(hiddenRes.status).toBe(200);
    expect(((await hiddenRes.json()) as any).result.resources).toEqual([]);

    const deniedRes = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${limitedToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "resources/read",
        "Mcp-Name": APPS_UI_URI,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: APPS_UI_URI, _meta: modernMeta },
      }),
    });
    expect(deniedRes.status).toBe(403);

    // Mismatched Mcp-Name header is rejected with -32020
    const mismatchRes = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${appsToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "resources/read",
        "Mcp-Name": "ui://disposabl/other.html",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: APPS_UI_URI, _meta: modernMeta },
      }),
    });
    expect(mismatchRes.status).toBe(400);
    expect(((await mismatchRes.json()) as any).error.code).toBe(-32020);

    // server/discover advertises resources + ui extension
    const discoverRes = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${appsToken}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "server/discover",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "server/discover",
        params: { _meta: modernMeta },
      }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverJson = (await discoverRes.json()) as any;
    expect(discoverJson.result.capabilities.extensions[MCP_APP_EXTENSION_ID]).toEqual({
      mimeTypes: [MCP_APP_MIME_TYPE],
    });
  });

  test("unauthenticated POST /mcp returns trimmed WWW-Authenticate and actionable JSON body", async () => {
    const t = setupMcpTest({});
    for (const method of ["initialize", "resources/list"]) {
      const res = await t.fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
      });
      expect(res.status).toBe(401);
      const challenge = res.headers.get("WWW-Authenticate") ?? "";
      expect(challenge).toBe(`Bearer resource_metadata="${TEST_SITE_URL}/.well-known/oauth-protected-resource/mcp"`);
      expect(challenge).not.toContain("scope=");
      const body = (await res.json()) as any;
      expect(body.error).toBe("unauthorized");
      expect(body.error_description).toContain(`${TEST_SITE_URL}/.well-known/oauth-protected-resource/mcp`);
      expect(body.error_description).toContain(`${TEST_SITE_URL}/connect`);
      expect(body.resource_metadata).toBe(`${TEST_SITE_URL}/.well-known/oauth-protected-resource/mcp`);
      expect(body.authorization_server).toBe(`${TEST_SITE_URL}/.well-known/oauth-authorization-server`);
    }

    const badTokenRes = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid_token_value",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }),
    });
    expect(badTokenRes.status).toBe(401);
    const badChallenge = badTokenRes.headers.get("WWW-Authenticate") ?? "";
    expect(badChallenge).toContain('error="invalid_token"');
    expect(badChallenge).not.toContain("scope=");
    expect(((await badTokenRes.json()) as any).error).toBe("invalid_token");
  });

  test("OAuth metadata advertises CIMD support and serves well-known discovery aliases", async () => {
    const t = setupMcpTest({});
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/mcp",
      "/.well-known/openid-configuration",
      "/.well-known/openid-configuration/mcp",
    ]) {
      const res = await t.fetch(path, { method: "GET" });
      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const metadata = (await res.json()) as any;
      expect(metadata.issuer).toBe(TEST_SITE_URL);
      expect(metadata.client_id_metadata_document_supported).toBe(true);
      expect(metadata.authorization_endpoint).toBe(`${TEST_SITE_URL}/mcp/oauth/authorize`);
      expect(metadata.token_endpoint).toBe(`${TEST_SITE_URL}/mcp/oauth/token`);
      expect(metadata.registration_endpoint).toBe(`${TEST_SITE_URL}/mcp/oauth/register`);

      const preflight = await t.fetch(path, { method: "OPTIONS" });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    }
    expect(DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS).toContain("claude.ai");
    expect(DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS).toContain("chatgpt.com");
    expect(DEFAULT_CLIENT_METADATA_DOCUMENT_HOSTS).toContain("vscode.dev");
  });

  test("verifyGatewayOrigin accepts valid ECDSA P-256 origin attestations and rejects spoofing", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const spki = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
    const sign = async (upstream: string, publicOrigin: string) =>
      Buffer.from(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          pair.privateKey,
          new TextEncoder().encode(`${upstream}\n${publicOrigin}`),
        ),
      ).toString("base64url");

    for (const publicOrigin of [
      "https://snowglobe-3d.disposabl.xyz",
      "https://snowglobe-3d--pr-42.disposabl.xyz",
      "https://chef.example.com",
    ]) {
      const sig = await sign("https://reliable-caiman-910.convex.site", publicOrigin);
      const req = new Request("https://reliable-caiman-910.convex.site/mcp", {
        headers: { [GATEWAY_ORIGIN_HEADER]: publicOrigin, [GATEWAY_ORIGIN_SIG_HEADER]: sig },
      });
      expect(await verifyGatewayOrigin(req, spki)).toBe(publicOrigin);
    }

    // Wrong upstream origin (cross-tenant replay) is rejected
    const replaySig = await sign("https://other-app.convex.site", "https://snowglobe-3d.disposabl.xyz");
    expect(
      await verifyGatewayOrigin(
        new Request("https://reliable-caiman-910.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://snowglobe-3d.disposabl.xyz", [GATEWAY_ORIGIN_SIG_HEADER]: replaySig },
        }),
        spki,
      ),
    ).toBeNull();

    // Missing or tampered signature, http://, path, or *.convex.site origin are rejected
    const goodSig = await sign("https://reliable-caiman-910.convex.site", "https://snowglobe-3d.disposabl.xyz");
    expect(
      await verifyGatewayOrigin(
        new Request("https://reliable-caiman-910.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://snowglobe-3d.disposabl.xyz" },
        }),
        spki,
      ),
    ).toBeNull();
    expect(
      await verifyGatewayOrigin(
        new Request("https://reliable-caiman-910.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://evil.example.com", [GATEWAY_ORIGIN_SIG_HEADER]: goodSig },
        }),
        spki,
      ),
    ).toBeNull();
    const convexSig = await sign("https://reliable-caiman-910.convex.site", "https://spoof.convex.site");
    expect(
      await verifyGatewayOrigin(
        new Request("https://reliable-caiman-910.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://spoof.convex.site", [GATEWAY_ORIGIN_SIG_HEADER]: convexSig },
        }),
        spki,
      ),
    ).toBeNull();

    // Production key rejects foreign test signatures
    expect(
      await verifyGatewayOrigin(
        new Request("https://reliable-caiman-910.convex.site/mcp", {
          headers: { [GATEWAY_ORIGIN_HEADER]: "https://snowglobe-3d.disposabl.xyz", [GATEWAY_ORIGIN_SIG_HEADER]: goodSig },
        }),
      ),
    ).toBeNull();
  });

  test("2025-03-26 JSON-RPC batch combines tools/list enrichment and resources/list", async () => {
    const token = "mcp_sk_batch_user";
    const tokensByHash: Record<string, { userId: string; scopes: string[]; grantId: string }> = {};
    const t = setupMcpTest(tokensByHash);
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    tokensByHash[await sha256Hex(token)] = { userId, scopes: ["apps_list"], grantId: "g-batch" };

    const res = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-03-26",
      },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 11, method: "resources/list", params: {} },
      ]),
    });
    expect(res.status).toBe(200);
    const batch = (await res.json()) as any[];
    expect(batch).toHaveLength(2);
    expect(batch[0].id).toBe(10);
    expect(batch[0].result.tools[0]._meta.ui.resourceUri).toBe(APPS_UI_URI);
    expect(batch[1].id).toBe(11);
    expect(batch[1].result.resources[0].uri).toBe(APPS_UI_URI);
  });

  test("disposabl/valid-mcp-ui ESLint rule validates components deterministically", () => {
    const appDir = resolve(process.cwd(), "../../apps/app");
    const lintFile = resolve(process.cwd(), "convex/apps/internal.ts");
    const linter = new Linter();
    const lint = (code: string) =>
      linter.verify(
        code,
        [
          {
            files: ["**/*.ts"],
            languageOptions: { parser: tsParser },
            plugins: { disposabl: disposablMcpUiPlugin },
            rules: { "disposabl/valid-mcp-ui": "error" },
          },
        ],
        { filename: lintFile },
      );

    // Valid component passes
    expect(validateMcpUiTarget({ appDir, rawTarget: "components/apps/AppsListView" })).toEqual([]);
    expect(
      lint(`
        export const list = platform.internalQuery({
          platforms: true,
          ui: "components/apps/AppsListView",
          args: {},
          returns: v.null(),
          handler: async () => null,
        });
      `),
    ).toEqual([]);

    // Missing component reports error with nearby suggestions
    const missing = lint(`
      export const list = platform.internalQuery({
        platforms: true,
        ui: "components/apps/DoesNotExist",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.message).toContain("was not found");
    expect(missing[0]!.message).toContain("components/apps/AppsListView");

    // Wrong named export reports error
    const badExport = lint(`
      export const list = platform.internalQuery({
        platforms: true,
        ui: { component: "components/apps/AppsListView", export: "WrongExport" },
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(badExport).toHaveLength(1);
    expect(badExport[0]!.message).toContain('does not export "WrongExport"');

    // Non-component file (no React component export) reports error
    const noComponent = lint(`
      export const list = platform.internalQuery({
        platforms: true,
        ui: "lib/types",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(noComponent).toHaveLength(1);
    expect(noComponent[0]!.message).toContain("has no React component export");

    // Screen coupled transitively to convex/react reports exact import chain
    const coupled = lint(`
      export const list = platform.internalQuery({
        platforms: true,
        ui: "components/apps/AppsListScreen",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(coupled).toHaveLength(1);
    expect(coupled[0]!.message).toContain("convex/react");

    // Setting ui when MCP is disabled reports error
    const noMcp = lint(`
      export const list = platform.internalQuery({
        platforms: { api: true, mcp: false },
        ui: "components/apps/AppsListView",
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(noMcp).toHaveLength(1);
    expect(noMcp[0]!.message).toContain("without enabling MCP");

    // Empty ui object without component reports error
    const emptyObj = lint(`
      export const list = platform.internalQuery({
        platforms: true,
        ui: { title: "Missing component" },
        args: {},
        returns: v.null(),
        handler: async () => null,
      });
    `);
    expect(emptyObj).toHaveLength(1);
    expect(emptyObj[0]!.message).toContain("must specify a `component` path");
  });

  test("every MCP App component callTool() target matches a registered MCP tool in platforms.generated.json", () => {
    const manifest = JSON.parse(readFileSync(resolve(process.cwd(), "platforms.generated.json"), "utf8")) as {
      operations: Array<{ path: string; platforms?: { mcp?: boolean }; ui?: { target?: string } }>;
    };
    const mcpTools = new Set(
      manifest.operations
        .filter((op) => op.platforms?.mcp !== false)
        .map((op) => op.path.replace(/\//g, "_")),
    );
    const uiComponents = new Set(
      manifest.operations.map((op) => op.ui?.target).filter((c): c is string => Boolean(c)),
    );
    expect(uiComponents.size).toBeGreaterThan(0);

    const appDir = resolve(process.cwd(), "../../apps/app");
    const called: Array<{ component: string; tool: string }> = [];
    for (const component of uiComponents) {
      const source = readFileSync(resolve(appDir, `${component}.tsx`), "utf8");
      for (const match of source.matchAll(/\.callTool\(\s*['"]([^'"]+)['"]/g)) {
        called.push({ component, tool: match[1]! });
      }
    }
    expect(called.length).toBeGreaterThan(0);
    for (const { component, tool } of called) {
      expect(mcpTools.has(tool), `${component} calls unregistered MCP tool "${tool}"`).toBe(true);
    }
  });
});
