import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { sha256Base64Url, signFeedbackToken } from "@disposabl/kit/server/feedback";
import {
  GATEWAY_ORIGIN_HEADER,
  GATEWAY_ORIGIN_SIG_HEADER,
  normalizeResourceName,
  verifyGatewayOrigin,
} from "@disposabl/kit/server/lib/mcpApps";
import { relayUrl } from "@disposabl/kit/server/notifications/schema";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { exportJWK, SignJWT, type JSONWebKeySet } from "jose";
import { internal } from "../convex/_generated/api";
import { MAX_RELAY_BODY_BYTES } from "../convex/feedbackRelay";
import { sealSecret } from "../convex/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const SITE_URL = "https://some.convex.site";
const ENC_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest(staticAssets: Record<string, { storageUrl: string; etag?: string }> = {}) {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  t.registerComponent("auth", defineSchema({}), { "./_generated/api.js": async () => ({}) });
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      resolveAssetForHttp: queryGeneric({
        args: { path: v.string(), spaFallback: v.optional(v.boolean()) },
        handler: async (_ctx, { path }) => staticAssets[path] ?? null,
      }),
    }),
  });
  t.registerComponent("mcp", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./tokens.ts": async () => ({
      verify: queryGeneric({
        args: { hash: v.string(), now: v.number() },
        handler: async () => null,
      }),
      touch: mutationGeneric({ args: { grantId: v.string() }, handler: async () => null }),
    }),
  });
  return t;
}

async function makeEs256Signer(issuer: string, kid = "k1") {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };
  return {
    jwks: { keys: [jwk] } as JSONWebKeySet,
    sign: async (audience: string, reportId: string, rawBody: string, overrideIssuer = issuer) =>
      new SignJWT({ aud: audience, reportId, bodyHash: await sha256Base64Url(rawBody) })
        .setProtectedHeader({ alg: "ES256", typ: "JWT", kid })
        .setJti(crypto.randomUUID())
        .setIssuer(overrideIssuer)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + 300)
        .sign(privateKey),
  };
}

async function makeRsaPem() {
  const { privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const b64 =
    btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey))))
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

describe("MCP and signed relay invariants", () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONVEX_CLOUD_URL",
    "CONNECTIONS_ENCRYPTION_KEY",
    "GITHUB_CLIENT_ID",
    "GITHUB_APP_PRIVATE_KEY",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = SITE_URL;
    process.env.CONVEX_CLOUD_URL = "https://some.convex.cloud";
    process.env.CONNECTIONS_ENCRYPTION_KEY = ENC_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("normalizeResourceName blocks traversal and invalid characters", () => {
    expect(normalizeResourceName("components/apps/AppsListView")).toBe("apps-list-view");
    expect(normalizeResourceName("apps-list")).toBe("apps-list");
    expect(() => normalizeResourceName("../secret")).toThrow(/Invalid MCP App UI target/);
    expect(() => normalizeResourceName("bad path/with spaces")).toThrow(
      /Invalid MCP App UI target/,
    );
  });

  test("unauthenticated POST /mcp returns 401 with WWW-Authenticate metadata", async () => {
    const t = setupTest();
    const res = await t.fetch("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toBe(
      `Bearer resource_metadata="${SITE_URL}/.well-known/oauth-protected-resource/mcp"`,
    );
    expect(challenge).not.toContain("scope=");
    expect(await res.json()).toMatchObject({
      error: "unauthorized",
      resource_metadata: `${SITE_URL}/.well-known/oauth-protected-resource/mcp`,
    });

    const invalid = await t.fetch("/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer invalid_token", "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }),
    });
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  test("verifyGatewayOrigin accepts valid P-256 attestations and rejects spoofing", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]);
    const spki = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString(
      "base64",
    );
    const sign = async (upstream: string, origin: string) =>
      Buffer.from(
        await crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          pair.privateKey,
          new TextEncoder().encode(`${upstream}\n${origin}`),
        ),
      ).toString("base64url");

    const upstream = "https://reliable-caiman-910.convex.site";
    const goodOrigin = "https://snowglobe-3d.disposabl.xyz";
    const goodSig = await sign(upstream, goodOrigin);
    expect(
      await verifyGatewayOrigin(
        new Request(`${upstream}/mcp`, {
          headers: { [GATEWAY_ORIGIN_HEADER]: goodOrigin, [GATEWAY_ORIGIN_SIG_HEADER]: goodSig },
        }),
        spki,
      ),
    ).toBe(goodOrigin);

    const replaySig = await sign("https://other-app.convex.site", goodOrigin);
    const convexSig = await sign(upstream, "https://spoof.convex.site");
    for (const headers of [
      { [GATEWAY_ORIGIN_HEADER]: goodOrigin, [GATEWAY_ORIGIN_SIG_HEADER]: replaySig },
      { [GATEWAY_ORIGIN_HEADER]: goodOrigin },
      { [GATEWAY_ORIGIN_HEADER]: "https://evil.example.com", [GATEWAY_ORIGIN_SIG_HEADER]: goodSig },
      {
        [GATEWAY_ORIGIN_HEADER]: "https://spoof.convex.site",
        [GATEWAY_ORIGIN_SIG_HEADER]: convexSig,
      },
    ]) {
      expect(
        await verifyGatewayOrigin(new Request(`${upstream}/mcp`, { headers }), spki),
      ).toBeNull();
    }
    expect(
      await verifyGatewayOrigin(
        new Request(`${upstream}/mcp`, {
          headers: { [GATEWAY_ORIGIN_HEADER]: goodOrigin, [GATEWAY_ORIGIN_SIG_HEADER]: goodSig },
        }),
      ),
    ).toBeNull();
  });

  test("UI component callTool targets match registered MCP tools in platforms.generated.json", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(import.meta.dir, "../platforms.generated.json"), "utf8"),
    ) as {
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

    const appDir = resolve(import.meta.dir, "../../../apps/app");
    const called: Array<{ component: string; tool: string }> = [];
    for (const component of uiComponents) {
      for (const match of readFileSync(resolve(appDir, `${component}.tsx`), "utf8").matchAll(
        /\.callTool\(\s*['"]([^'"]+)['"]/g,
      )) {
        called.push({ component, tool: match[1]! });
      }
    }
    expect(called.length).toBeGreaterThan(0);
    for (const { component, tool } of called) {
      expect(mcpTools.has(tool), `${component} calls unregistered MCP tool "${tool}"`).toBe(true);
    }
  });

  test("/api/feedback verifies deployment JWT via JWKS, rejects invalid JWTs, and scrubs secrets", async () => {
    const appIssuer = "https://cool-chef-123.convex.cloud";
    const signer = await makeEs256Signer(appIssuer, "app-k1");
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makeRsaPem();

    const t = setupTest();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "fb-orbit",
        name: "Orbit",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "orbit",
          github: { owner: "acme", installationId: "9001", repoName: "orbit", repositoryId: 777 },
          convex: {
            teamId: 1,
            projectId: 101,
            deploymentName: "cool-chef-123",
            siteUrl: "https://cool-chef-123.convex.site",
          },
          readyAt: Date.now(),
        },
      });
    });

    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      calls.push({ url, method, body });
      if (url === `${appIssuer}/.well-known/jwks.json`) return Response.json(signer.jwks);
      if (url === "https://api.github.com/app/installations/9001/access_tokens")
        return Response.json({ token: "ghs_test_tok" });
      if (url === "https://api.github.com/repos/acme/orbit/issues")
        return Response.json({ number: 55, html_url: "https://github.com/acme/orbit/issues/55" });
      return Response.json([]);
    }) as typeof fetch;

    const validBody = JSON.stringify({
      reportId: "fb_orbit_1",
      kind: "bug",
      source: "human",
      platform: "web",
      message: "Crash on checkout with Bearer secret_token_1234567890",
      attachments: [],
    });
    expect((await t.fetch("/api/feedback", { method: "POST", body: validBody })).status).toBe(401);
    const unknownTok = await signer.sign(
      "https://orbit.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      validBody,
      "https://evil-999.convex.cloud",
    );
    const subTok = await signer.sign(
      "https://orbit.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      validBody,
      `${appIssuer}/components/auth`,
    );
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${unknownTok}` },
          body: validBody,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${subTok}` },
          body: validBody,
        })
      ).status,
    ).toBe(401);
    expect(calls).toHaveLength(0);

    const goodTok = await signer.sign(
      "https://orbit.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      validBody,
    );
    const wrongAudTok = await signer.sign(
      "https://other.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      validBody,
    );
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${wrongAudTok}` },
          body: validBody,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${goodTok}` },
          body: `${validBody} `,
        })
      ).status,
    ).toBe(401);

    calls.length = 0;
    const ok = await t.fetch("/api/feedback", {
      method: "POST",
      headers: { Authorization: `Bearer ${goodTok}`, "Content-Type": "application/json" },
      body: validBody,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "ok", issueNumber: 55, deduplicated: false });
    const issueCall = calls.find(
      (c) => c.url === "https://api.github.com/repos/acme/orbit/issues" && c.method === "POST",
    );
    expect(issueCall?.body?.title).toBe("Crash on checkout with Bearer [redacted]");
    expect(String(issueCall?.body?.body)).not.toContain("secret_token_1234567890");

    // Exact replay returns cached result without creating a duplicate issue; conflicting body returns 409; UTF-8 byte cap returns 413
    const prevIssueCalls = calls.filter(
      (c) => c.url === "https://api.github.com/repos/acme/orbit/issues",
    ).length;
    const replay = await t.fetch("/api/feedback", {
      method: "POST",
      headers: { Authorization: `Bearer ${goodTok}`, "Content-Type": "application/json" },
      body: validBody,
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ status: "ok", issueNumber: 55 });
    expect(
      calls.filter((c) => c.url === "https://api.github.com/repos/acme/orbit/issues").length,
    ).toBe(prevIssueCalls);

    const conflictBody = JSON.stringify({
      reportId: "fb_orbit_1",
      kind: "bug",
      source: "human",
      platform: "web",
      message: "Tampered",
      attachments: [],
    });
    const conflictTok = await signer.sign(
      "https://orbit.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      conflictBody,
    );
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${conflictTok}`, "Content-Type": "application/json" },
          body: conflictBody,
        })
      ).status,
    ).toBe(409);

    const bigBody = JSON.stringify({
      reportId: "fb_utf8_cap",
      kind: "bug",
      source: "human",
      platform: "web",
      message: "€".repeat(Math.floor(MAX_RELAY_BODY_BYTES / 2)),
      attachments: [],
    });
    expect(bigBody.length).toBeLessThan(MAX_RELAY_BODY_BYTES);
    expect(new TextEncoder().encode(bigBody).byteLength).toBeGreaterThan(MAX_RELAY_BODY_BYTES);
    const bigTok = await signer.sign(
      "https://orbit.disposabl.xyz/api/feedback",
      "fb_utf8_cap",
      bigBody,
    );
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${bigTok}`, "Content-Type": "application/json" },
          body: bigBody,
        })
      ).status,
    ).toBe(413);
  });

  test("/api/notifications rejects unregistered issuers, cross-route JWTs, tampered bodies, and deduplicates replays", async () => {
    process.env.CONVEX_CLOUD_URL = "https://pulse-prod.convex.cloud";
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const token = await sealSecret(userId, "googleCloud:alice", "mockToken");
    const appId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "pulse-1",
        name: "Pulse",
        platforms: ["android"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "pulse",
          github: { owner: "test", installationId: "1", repoName: "pulse", repositoryId: 9 },
          convex: {
            teamId: 1,
            projectId: 2,
            deploymentName: "pulse-prod",
            siteUrl: "https://pulse-prod.convex.site",
          },
          readyAt: Date.now(),
        },
      });
      await ctx.db.insert("connections", {
        userId,
        googleCloud: {
          email: "ops@example.org",
          subject: "alice",
          accessToken: token,
          scopes: [],
          connectedAt: Date.now(),
        },
      });
      return id;
    });
    const [job] = await t.mutation(internal.notifications.internal.prepareEnable, {
      appId,
      userId,
      platforms: ["android"],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
      waiting: [],
      webOnly: false,
    });
    await t.mutation(internal.notifications.internal.finishProvision, {
      providerId: job.providerId,
      opSeq: job.opSeq,
      result: {
        ok: true,
        syncedGithub: true,
        targetId: "dev.pulse",
        androidPush: {
          packageName: "dev.pulse",
          androidAppId: "a",
          projectId: "own-project",
          projectNumber: "33",
        },
      },
    });

    const requests: string[] = [];
    const jwks = await t.jwks();
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith("jwks.json")) return Response.json(jwks);
      if (new Headers(init?.headers).get("authorization") !== "Bearer mockToken")
        return new Response(null, { status: 403 });
      return Response.json({ name: "projects/own-project/messages/ok" });
    }) as typeof fetch;

    const body = JSON.stringify({
      deliveryId: "delivery-1",
      attempt: 1,
      notificationId: "item-1",
      expiresAt: Date.now() + 60_000,
      content: { title: "Test", body: "Event", url: "/orders/1" },
      endpoint: { platform: "android", token: "a".repeat(64) },
    });
    const sign = (raw: string, audience = relayUrl) =>
      t.run(() => signFeedbackToken({ audience, reportId: "delivery-1", body: raw }));
    const send = (jwt: string, raw = body) =>
      t.fetch("/api/notifications", {
        method: "POST",
        body: raw,
        headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      });

    const jwt = await sign(body);
    const otherJwt = await (
      await makeEs256Signer("https://other.convex.cloud")
    ).sign(relayUrl, "delivery-1", body);
    expect(
      await t.query(internal.notifications.relay.lookup, { issuer: "https://other.convex.cloud" }),
    ).toBeNull();
    expect((await send(otherJwt)).status).toBe(401);
    expect((await send(await sign(body, "https://www.disposabl.dev/api/feedback"))).status).toBe(
      401,
    );
    expect((await send(jwt, `${body} `)).status).toBe(401);
    expect(requests.filter((u) => !u.endsWith("jwks.json"))).toEqual([]);

    expect(await (await send(jwt)).json()).toMatchObject({
      status: "accepted",
      providerId: "projects/own-project/messages/ok",
    });
    expect(await (await send(jwt)).json()).toMatchObject({ status: "accepted" });
    expect(requests.filter((u) => !u.endsWith("jwks.json"))).toEqual([
      "https://fcm.googleapis.com/v1/projects/own-project/messages:send",
    ]);

    // Mixed-case issuer normalizes and multibyte UTF-8 body > 12_000 bytes returns 413
    expect(
      await t.query(internal.notifications.relay.lookup, {
        issuer: "https://PULSE-PROD.convex.cloud",
      }),
    ).not.toBeNull();
    const bigPush = JSON.stringify({
      deliveryId: "utf8-cap",
      attempt: 1,
      notificationId: "i",
      expiresAt: Date.now() + 60_000,
      content: { title: "T", body: "€".repeat(5_000) },
      endpoint: { platform: "android", token: "a".repeat(64) },
    });
    expect(bigPush.length).toBeLessThan(12_000);
    expect(new TextEncoder().encode(bigPush).byteLength).toBeGreaterThan(12_000);
    expect((await send(await sign(bigPush), bigPush)).status).toBe(413);
  });

  test("GET /start and /start.md negotiate HTML vs raw Markdown with CORS, Vary, and ETag", async () => {
    const startAssets: Record<string, { storageUrl: string; etag: string; body: string }> = {
      "/start.md": {
        storageUrl: "https://storage.example/start.md",
        etag: '"start-md-v1"',
        body: "# Build an App with Disposabl\n\nFollow these steps.\n",
      },
      "/start.html": {
        storageUrl: "https://storage.example/start.html",
        etag: '"start-html-v1"',
        body: '<!doctype html><html><head><link rel="alternate" type="text/markdown" href="/start.md"></head><body><h1>Start with your coding agent</h1></body></html>',
      },
    };
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      const match = Object.values(startAssets).find((a) => a.storageUrl === url);
      if (!match) return new Response("Not Found", { status: 404 });
      return new Response(match.body, { status: 200 });
    }) as typeof fetch;

    const t = setupTest(
      Object.fromEntries(
        Object.entries(startAssets).map(([k, v]) => [
          k,
          { storageUrl: v.storageUrl, etag: v.etag },
        ]),
      ),
    );

    const rawMd = await t.fetch("/start.md", {
      method: "GET",
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    expect(rawMd.status).toBe(200);
    expect(rawMd.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(rawMd.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(await rawMd.text()).toContain("# Build an App with Disposabl");

    const browserHtml = await t.fetch("/start", {
      method: "GET",
      headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
    });
    expect(browserHtml.status).toBe(200);
    expect(browserHtml.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(browserHtml.headers.get("Vary")).toBe("Accept");
    expect(browserHtml.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
    expect(browserHtml.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(await browserHtml.text()).toContain("Start with your coding agent");

    for (const accept of [
      undefined,
      "*/*",
      "text/markdown",
      "text/plain",
      "text/html, text/markdown",
    ]) {
      const res = await t.fetch("/start", {
        method: "GET",
        headers: accept ? { Accept: accept } : undefined,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
      expect(res.headers.get("Vary")).toBe("Accept");
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await res.text()).toContain("# Build an App with Disposabl");
    }

    // Trailing slash /start/ matches /start negotiation for both browsers and agents
    const slashHtml = await t.fetch("/start/", {
      method: "GET",
      headers: { Accept: "text/html" },
    });
    expect(slashHtml.status).toBe(200);
    expect(slashHtml.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(slashHtml.headers.get("Vary")).toBe("Accept");

    const slashMd = await t.fetch("/start/", {
      method: "GET",
      headers: { Accept: "*/*" },
    });
    expect(slashMd.status).toBe(200);
    expect(slashMd.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(slashMd.headers.get("Vary")).toBe("Accept");
    expect(slashMd.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const notModified = await t.fetch("/start", {
      method: "GET",
      headers: { Accept: "*/*", "If-None-Match": '"start-md-v1"' },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("Vary")).toBe("Accept");
    expect(notModified.headers.get("ETag")).toBe('"start-md-v1"');

    expect((await setupTest({}).fetch("/start.md", { method: "GET" })).status).toBe(404);
  });
});
