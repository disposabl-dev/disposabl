import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { sha256Base64Url } from "@disposabl/kit/server/feedback";
import { convexTest } from "convex-test";
import { exportJWK, SignJWT, type JSONWebKeySet } from "jose";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const ENV_KEYS = [
  "CONVEX_CLOUD_URL",
  "CONVEX_SITE_URL",
  "DISPOSABL_SITE_URL",
  "FEEDBACK_GITHUB_REPO",
  "GITHUB_CLIENT_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_TOKEN",
] as const;

let savedEnv: Record<string, string | undefined> = {};
let originalFetch: typeof fetch;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function makeEs256Signer(issuer: string, kid = "k1") {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };
  return {
    issuer,
    jwks: { keys: [jwk] } as JSONWebKeySet,
    sign: async (audience: string, reportId: string, rawBody: string, overrideIssuer = issuer) =>
      new SignJWT({ aud: audience, reportId, bodyHash: await sha256Base64Url(rawBody) })
        .setProtectedHeader({ alg: "ES256", typ: "JWT", kid })
        .setIssuer(overrideIssuer)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + 300)
        .sign(privateKey),
  };
}

async function makeTestGitHubAppPem() {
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
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey));
  const b64 = btoa(String.fromCharCode(...pkcs8)).match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  return t;
}

describe("/api/feedback deployment-JWT relay", () => {
  test("resolveTarget looks up prod apps (including Disposabl itself and active custom domains) and previews via DB, ignoring FEEDBACK_GITHUB_REPO", async () => {
    process.env.CONVEX_CLOUD_URL = "https://disposabl-main.convex.cloud";
    process.env.CONVEX_SITE_URL = "https://disposabl-main.convex.site";
    process.env.FEEDBACK_GITHUB_REPO = "should-be-ignored/repo";

    const t = setupTest();
    const { appId, dupAppId } = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      const now = Date.now();
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-disposabl",
        name: "Disposabl",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "9000", repoName: "disposabl", repositoryId: 700 },
          convex: { teamId: 1, projectId: 100, deploymentName: "disposabl-main", siteUrl: "https://disposabl-main.convex.site" },
          readyAt: now,
        },
      });
      const appId = await ctx.db.insert("v2Apps", {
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
          convex: { teamId: 1, projectId: 101, deploymentName: "cool-chef-123", siteUrl: "https://cool-chef-123.convex.site" },
          readyAt: now,
        },
      });
      await ctx.db.insert("v2Domains", {
        userId,
        appId,
        hostname: "orbit.example.com",
        apexDomain: "orbit.example.com",
        isApex: true,
        deploymentName: "cool-chef-123",
        state: {
          kind: "verified",
          verifiedAt: now,
          lastCheckedAt: now,
        },
      });
      await ctx.db.insert("v2Domains", {
        userId,
        appId,
        hostname: "pending.example.com",
        apexDomain: "pending.example.com",
        isApex: false,
        deploymentName: "cool-chef-123",
        state: {
          kind: "unverified",
          lastCheckedAt: now,
          nextCheckAt: now + 60_000,
          checkCount: 0,
        },
      });
      await ctx.db.insert("v2Previews", {
        appId,
        branch: "refs/pull/42/merge",
        slug: "pr-42",
        hostname: "orbit--pr-42.disposabl.xyz",
        state: {
          kind: "published",
          siteUrl: "https://brave-otter-456.convex.site",
          publishedAt: now,
          archiveAt: now + 60_000,
        },
      });
      const dupAppId = await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-dup-a",
        name: "DupA",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "dup-a",
          github: { owner: "acme", installationId: "9002", repoName: "dup-a", repositoryId: 778 },
          convex: { teamId: 1, projectId: 102, deploymentName: "dup-site-789", siteUrl: "https://dup-site-789.convex.site" },
          readyAt: now,
        },
      });
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-dup-b",
        name: "DupB",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "dup-b",
          github: { owner: "acme", installationId: "9002", repoName: "dup-b", repositoryId: 779 },
          convex: { teamId: 1, projectId: 103, deploymentName: "dup-site-789", siteUrl: "https://dup-site-789.convex.site" },
          readyAt: now,
        },
      });
      const v2AppId = await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "k-v2-fb-1",
        name: "Orbit V2",
        platforms: ["web"],
        features: [],
        state: {
          kind: "ready",
          slug: "orbit-v2",
          github: { owner: "acme", repoName: "orbit-v2", repositoryId: 780, installationId: "9003" },
          convex: {
            teamId: 1,
            projectId: 104,
            deploymentName: "v2-orbit-999",
            siteUrl: "https://v2-orbit-999.convex.site",
          },
          readyAt: Date.now(),
        },
      });
      await ctx.db.insert("v2Domains", {
        userId,
        appId: v2AppId,
        hostname: "app.orbitv2.io",
        apexDomain: "orbitv2.io",
        isApex: false,
        deploymentName: "v2-orbit-999",
        state: { kind: "verified", verifiedAt: Date.now(), lastCheckedAt: Date.now() },
      });
      await ctx.db.insert("v2Domains", {
        userId,
        appId: v2AppId,
        hostname: "staging.orbitv2.io",
        apexDomain: "orbitv2.io",
        isApex: false,
        deploymentName: "v2-orbit-999",
        state: {
          kind: "unverified",
          lastCheckedAt: Date.now(),
          nextCheckAt: Date.now() + 60_000,
          checkCount: 0,
        },
      });
      return { appId, dupAppId };
    });
    expect(appId).toBeTruthy();
    expect(dupAppId).toBeTruthy();

    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://disposabl-main.convex.cloud",
      }),
    ).toEqual({
      githubOwner: "disposabl-dev",
      githubRepoName: "disposabl",
      githubRepositoryId: 700,
      installationId: "9000",
      expectedAudiences: [
        "https://disposabl-main.convex.site/api/feedback",
        "https://disposabl.disposabl.xyz/api/feedback",
        "https://www.disposabl.dev/api/feedback",
      ],
    });

    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://cool-chef-123.convex.cloud",
      }),
    ).toEqual({
      githubOwner: "acme",
      githubRepoName: "orbit",
      githubRepositoryId: 777,
      installationId: "9001",
      expectedAudiences: [
        "https://cool-chef-123.convex.site/api/feedback",
        "https://orbit.disposabl.xyz/api/feedback",
        "https://orbit.example.com/api/feedback",
        "https://www.orbit.example.com/api/feedback",
      ],
    });

    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://v2-orbit-999.convex.cloud",
      }),
    ).toEqual({
      githubOwner: "acme",
      githubRepoName: "orbit-v2",
      githubRepositoryId: 780,
      installationId: "9003",
      expectedAudiences: [
        "https://v2-orbit-999.convex.site/api/feedback",
        "https://orbit-v2.disposabl.xyz/api/feedback",
        "https://app.orbitv2.io/api/feedback",
      ],
    });

    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://brave-otter-456.convex.cloud",
      }),
    ).toEqual({
      githubOwner: "acme",
      githubRepoName: "orbit",
      githubRepositoryId: 777,
      installationId: "9001",
      expectedAudiences: [
        "https://brave-otter-456.convex.site/api/feedback",
        "https://orbit--pr-42.disposabl.xyz/api/feedback",
      ],
    });

    // Duplicate convexSiteUrl, component sub-issuer, and unknown issuer all fail closed.
    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://dup-site-789.convex.cloud",
      }),
    ).toBeNull();
    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://cool-chef-123.convex.cloud/components/auth",
      }),
    ).toBeNull();
    expect(
      await t.query(internal.v2.feedbackRelay.resolveTarget, {
        issuer: "https://unknown-app-999.convex.cloud",
      }),
    ).toBeNull();
  });

  test("verifies deployment JWT via JWKS, runs Decision 2 triage, mints installation token, publishes issue, and removes /github/feedback", async () => {
    const appIssuer = "https://cool-chef-123.convex.cloud";
    const signer = await makeEs256Signer(appIssuer, "app-k1");
    // Match mcpApps.spec.ts because convex/platformKeys.ts reads CONVEX_SITE_URL on module load.
    process.env.CONVEX_CLOUD_URL = "https://some.convex.cloud";
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makeTestGitHubAppPem();

    const t = setupTest();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      const now = Date.now();
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-orbit-2",
        name: "Orbit",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "orbit",
          github: { owner: "acme", installationId: "9001", repoName: "orbit", repositoryId: 777 },
          convex: { teamId: 1, projectId: 101, deploymentName: "cool-chef-123", siteUrl: "https://cool-chef-123.convex.site" },
          readyAt: now,
        },
      });
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-no-install",
        name: "NoInstall",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "no-install",
          github: { owner: "acme", installationId: "", repoName: "no-install", repositoryId: 778 },
          convex: { teamId: 1, projectId: 102, deploymentName: "no-install-123", siteUrl: "https://no-install-123.convex.site" },
          readyAt: now,
        },
      });
    });

    const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ url, method, body });
      if (url === `${appIssuer}/.well-known/jwks.json`) {
        return Response.json(signer.jwks);
      }
      if (url === "https://ai-gateway.convex.test/alpha/decisions") {
        return Response.json({
          model: "google/gemini-decision-2",
          answers: {
            kind: { type: "choice", choice: "bug", probabilities: { bug: 0.96, feedback: 0.04 } },
            priority: { type: "choice", choice: "high", probabilities: { high: 0.91 } },
            crash: { type: "noul", noul: 0.88 },
          },
        });
      }
      if (url === "https://api.github.com/app/installations/9001/access_tokens" && method === "POST") {
        return Response.json({ token: "ghs_test_install_token" });
      }
      if (url === "https://api.github.com/repos/acme/orbit/issues" && method === "POST") {
        return Response.json({ number: 55, html_url: "https://github.com/acme/orbit/issues/55" });
      }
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

    // Legacy /github/feedback route is removed.
    expect((await t.fetch("/github/feedback", { method: "POST", body: validBody })).status).toBe(404);

    // Missing token -> 401 (no outbound calls).
    expect((await t.fetch("/api/feedback", { method: "POST", body: validBody })).status).toBe(401);
    expect(calls).toHaveLength(0);

    // Unknown issuer and component sub-issuer -> 401 (no JWKS fetch / SSRF).
    const unknownTok = await signer.sign("https://unknown.disposabl.xyz/api/feedback", "fb_orbit_1", validBody, "https://evil-999.convex.cloud");
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${unknownTok}` }, body: validBody })).status,
    ).toBe(401);
    const subTok = await signer.sign("https://orbit.disposabl.xyz/api/feedback", "fb_orbit_1", validBody, `${appIssuer}/components/auth`);
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${subTok}` }, body: validBody })).status,
    ).toBe(401);
    expect(calls).toHaveLength(0);

    // App missing GitHub installation -> 404.
    const noInstallTok = await signer.sign(
      "https://no-install.disposabl.xyz/api/feedback",
      "fb_orbit_1",
      validBody,
      "https://no-install-123.convex.cloud",
    );
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${noInstallTok}` }, body: validBody })).status,
    ).toBe(404);
    expect(calls).toHaveLength(0);

    // Wrong audience -> 401.
    const wrongAudTok = await signer.sign("https://other.disposabl.xyz/api/feedback", "fb_orbit_1", validBody);
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${wrongAudTok}` }, body: validBody })).status,
    ).toBe(401);

    // Tampered body -> 401.
    const goodTok = await signer.sign("https://orbit.disposabl.xyz/api/feedback", "fb_orbit_1", validBody);
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${goodTok}` }, body: `${validBody} ` })).status,
    ).toBe(401);

    // Mismatched reportId claim -> 401.
    const wrongReportTok = await signer.sign("https://orbit.disposabl.xyz/api/feedback", "fb_other", validBody);
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${wrongReportTok}` }, body: validBody })).status,
    ).toBe(401);

    // Oversized Content-Length -> 413.
    expect(
      (
        await t.fetch("/api/feedback", {
          method: "POST",
          headers: { Authorization: `Bearer ${goodTok}`, "Content-Length": String(200 * 1024 * 1024) },
          body: validBody,
        })
      ).status,
    ).toBe(413);

    // Invalid payload with matching JWT -> 400.
    const badBody = JSON.stringify({
      reportId: "bad id!",
      kind: "bug",
      source: "human",
      platform: "web",
      message: "oops",
      attachments: [],
    });
    const badTok = await signer.sign("https://orbit.disposabl.xyz/api/feedback", "bad id!", badBody);
    expect(
      (await t.fetch("/api/feedback", { method: "POST", headers: { Authorization: `Bearer ${badTok}` }, body: badBody })).status,
    ).toBe(400);

    // Happy path: Decision 2 triage + direct installation token mint (no /repos/.../installation lookup) + issue created.
    calls.length = 0;
    const res = await t.fetch("/api/feedback", {
      method: "POST",
      headers: { Authorization: `Bearer ${goodTok}`, "Content-Type": "application/json" },
      body: validBody,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      aiProcessed: true,
      issueNumber: 55,
      issueUrl: "https://github.com/acme/orbit/issues/55",
      deduplicated: false,
    });
    expect(calls.some((c) => c.url.endsWith("/installation"))).toBe(false);
    const tokenCall = calls.find((c) => c.url === "https://api.github.com/app/installations/9001/access_tokens");
    expect(tokenCall?.body).toMatchObject({
      repository_ids: [777],
      permissions: { issues: "write" },
    });
    const issueCall = calls.find((c) => c.url === "https://api.github.com/repos/acme/orbit/issues" && c.method === "POST");
    expect(issueCall?.body?.title).toBe("Crash on checkout with Bearer [redacted]");
    expect(issueCall?.body?.labels).toContain("priority:high");
    expect(issueCall?.body?.labels).toContain("crash");
    expect(String(issueCall?.body?.body)).not.toContain("secret_token_1234567890");
  });

  test("returns 503 when GitHub App credentials are missing for a managed app", async () => {
    const appIssuer = "https://cool-chef-123.convex.cloud";
    const signer = await makeEs256Signer(appIssuer);
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_APP_PRIVATE_KEY;

    const t = setupTest();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-503",
        name: "Orbit",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "orbit",
          github: { owner: "acme", installationId: "9001", repoName: "orbit", repositoryId: 777 },
          convex: { teamId: 1, projectId: 101, deploymentName: "cool-chef-123", siteUrl: "https://cool-chef-123.convex.site" },
          readyAt: Date.now(),
        },
      });
    });

    const body = JSON.stringify({
      reportId: "fb_unavail",
      kind: "feedback",
      source: "human",
      platform: "web",
      message: "Hello",
      attachments: [],
    });
    const tok = await signer.sign("https://orbit.disposabl.xyz/api/feedback", "fb_unavail", body);
    const res = await t.fetch("/api/feedback", {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}` },
      body,
    });
    expect(res.status).toBe(503);
  });

  test("round-trips feedbackApi sender through /api/feedback to GitHub with real deployment JWT, even if FEEDBACK_GITHUB_REPO is set", async () => {
    process.env.CONVEX_CLOUD_URL = "https://some.convex.cloud";
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    process.env.DISPOSABL_SITE_URL = "https://override.example";
    process.env.FEEDBACK_GITHUB_REPO = "should-be-ignored/repo";
    process.env.GITHUB_TOKEN = "should-be-ignored";
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makeTestGitHubAppPem();

    const t = setupTest();
    await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "fb-roundtrip",
        name: "Disposabl",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "9000", repoName: "disposabl", repositoryId: 700 },
          convex: { teamId: 1, projectId: 100, deploymentName: "some", siteUrl: "https://some.convex.site" },
          readyAt: Date.now(),
        },
      });
    });

    const { api } = await import("../convex/_generated/api");
    const jwks = await t.jwks();
    const relayUrls: string[] = [];
    const downstream: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://www.disposabl.dev/api/feedback") {
        relayUrls.push(url);
        return t.fetch("/api/feedback", {
          method: init?.method,
          headers: init?.headers,
          body: init?.body,
        });
      }
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      downstream.push({ url, method, body });
      if (url === "https://some.convex.cloud/.well-known/jwks.json") {
        return Response.json(jwks);
      }
      if (url === "https://ai-gateway.convex.test/alpha/decisions") {
        return Response.json({
          model: "google/gemini-decision-2",
          answers: {
            kind: { type: "choice", choice: "bug", probabilities: { bug: 0.95, feedback: 0.05 } },
            priority: { type: "choice", choice: "medium", probabilities: { medium: 0.9 } },
          },
        });
      }
      if (url === "https://api.github.com/app/installations/9000/access_tokens" && method === "POST") {
        return Response.json({ token: "ghs_roundtrip_token" });
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/issues" && method === "POST") {
        return Response.json({ number: 99, html_url: "https://github.com/disposabl-dev/disposabl/issues/99" });
      }
      return Response.json([]);
    }) as typeof fetch;

    const { reportId } = await t.mutation(api.feedback.submit, {
      kind: "bug",
      message: "Round-trip feedback with Bearer secret_token_1234567890",
      platform: "web",
    });
    await t.finishAllScheduledFunctions(() => new Promise((resolve) => setTimeout(resolve, 5)));

    expect(relayUrls).toEqual(["https://www.disposabl.dev/api/feedback"]);
    const saved = await t.query(internal.feedback.get, { reportId });
    expect(saved).toMatchObject({
      status: "forwarded",
      aiProcessed: true,
      issueNumber: 99,
      issueUrl: "https://github.com/disposabl-dev/disposabl/issues/99",
    });
    const tokenCall = downstream.find((c) => c.url === "https://api.github.com/app/installations/9000/access_tokens");
    expect(tokenCall?.body).toMatchObject({ repository_ids: [700], permissions: { issues: "write" } });
    const issueCall = downstream.find(
      (c) => c.url === "https://api.github.com/repos/disposabl-dev/disposabl/issues" && c.method === "POST",
    );
    expect(issueCall?.body?.title).toBe("Round-trip feedback with Bearer [redacted]");
    expect(issueCall?.body?.labels).toContain("priority:medium");
    expect(String(issueCall?.body?.body)).not.toContain("secret_token_1234567890");
  });
});
