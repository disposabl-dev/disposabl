import { register as registerAgent } from "@convex-dev/agent/test";
import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import {
  registerEmail,
  registerResendStub,
  sentEmails,
  stubEmailSender,
} from "@convex-dev/auth/components/email/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { register as registerWorkflow } from "@convex-dev/workflow/test";
import workpoolTest from "@convex-dev/workpool/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { api, components, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import agentSchema from "../convex/components/agent/schema";
import { parseIconDataUrl, sanitizeSvgIcon, sealSecret } from "../convex/lib/core";
import { normalizeDomain } from "../convex/lib/domains";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const agentModules = import.meta.glob("../convex/components/agent/**/*.{ts,js}");
const SITE_URL = "https://some.convex.site";
const ENC_KEY = btoa("0123456789abcdef0123456789abcdef");
const SESSION_TTL = {
  accessTokenTtlSeconds: 1800,
  refreshInactivityTimeoutSeconds: 2_592_000,
  sessionMaxLifetimeSeconds: 7_776_000,
};
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1,
  0, 0, 0, 1,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const toDataUrl = (mime: string, bytes: Uint8Array) =>
  `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;

function setupTest() {
  const t = convexTest(schema, modules);
  const fileOwners = new Map<string, string>();
  registerCore(t);
  registerPassword(t);
  registerEmail(t);
  registerResendStub(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerUsername(t);
  registerMcp(t);
  rateLimiterTest.register(t);
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      getFileUrl: queryGeneric({
        args: { fileId: v.string(), userId: v.string() },
        handler: async (_ctx, { fileId, userId }) => {
          if (fileOwners.get(fileId) !== userId) throw new Error("Not found");
          return `https://signed.example/${userId}/${fileId}`;
        },
      }),
      deleteFiles: mutationGeneric({
        args: { fileIds: v.array(v.string()), userId: v.string() },
        handler: async (_c, { fileIds }) => fileIds.length,
      }),
      deleteUserFiles: mutationGeneric({
        args: { userId: v.string() },
        handler: async (_ctx, { userId }) => {
          for (const [id, owner] of fileOwners) if (owner === userId) fileOwners.delete(id);
          return null;
        },
      }),
    }),
  });
  t.registerComponent("agent", agentSchema, agentModules);
  registerAgent(t, "agent/agent");
  registerWorkflow(t, "agent/workflow");
  registerStateMachines(t, "agent/stateMachines");
  return { t, fileOwners };
}

async function signIn(t: ReturnType<typeof setupTest>["t"], userId: Id<"users">) {
  const tokens = await t.mutation(components.auth.public._internal_dangerous_signIn, {
    userId,
    componentPath: "authPassword",
    claims: { method: "emailPassword", profile: {} },
    ...SESSION_TTL,
  });
  return t.withIdentity(sessionIdentity(tokens));
}

async function verifyEmail(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  email: string,
) {
  const started = await t
    .withRequestMetadata({ ip: "127.0.0.1" })
    .mutation(components.authEmail.challenge.signUp._internal_dangerous_start, {
      userId,
      email,
      emailSender: await stubEmailSender(t),
      url: `${SITE_URL}/validate-email`,
    });
  if (!started.success) throw new Error("Email start failed");
  const match = /[?&]code=([^&\s"'<>]+)/.exec((await sentEmails(t)).at(-1)?.text ?? "");
  if (!match) throw new Error("Missing verification code");
  const done = await t.mutation(components.authEmail.challenge.signUp.complete, {
    browserSecret: started.browserSecret,
    emailCode: decodeURIComponent(match[1]),
  });
  if (!done.success) throw new Error("Email completion failed");
}

function seedReadyApp(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  slug: string,
  visibility: "private" | "unlisted" | "public",
  idNum: number,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: slug,
      platforms: ["web", "ios"],
      features: [],
      visibility,
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", repoName: slug, repositoryId: idNum, installationId: "101" },
        convex: {
          teamId: 42,
          projectId: idNum + 100,
          deploymentName: `prod-${slug}`,
          siteUrl: `https://prod-${slug}.convex.site`,
        },
        readyAt: Date.now(),
      },
    }),
  );
}

describe("auth and security invariants", () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONVEX_CLOUD_URL",
    "CONNECTIONS_ENCRYPTION_KEY",
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
    "BOAT_API_KEY",
    "CUBICLE_API_KEY",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = SITE_URL;
    process.env.CONVEX_CLOUD_URL = "https://some.convex.cloud";
    process.env.CONNECTIONS_ENCRYPTION_KEY = ENC_KEY;
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    process.env.BOAT_API_KEY = "";
    process.env.CUBICLE_API_KEY = "";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("unauthenticated me is null and verified email session resolves profile", async () => {
    const { t } = setupTest();
    expect(await t.query(api.users.me, {})).toBeNull();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    await verifyEmail(t, userId, "alice@example.com");
    expect(await (await signIn(t, userId)).query(api.users.me, {})).toEqual({
      userId,
      email: "alice@example.com",
      username: null,
      provider: null,
      label: "alice@example.com",
    });
  });

  test("private invite gate, opaque appId isolation, and non-artifact rejection", async () => {
    const { t, fileOwners } = setupTest();
    const [ownerId, readerId, strangerId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", { provider: "google", verifiedEmail: "owner@example.com" }),
      await ctx.db.insert("users", { provider: "google", verifiedEmail: "reader@example.com" }),
      await ctx.db.insert("users", { provider: "google", verifiedEmail: "stranger@example.com" }),
    ]);
    const [owner, reader, stranger] = await Promise.all([
      signIn(t, ownerId),
      signIn(t, readerId),
      signIn(t, strangerId),
    ]);
    const privateApp = await seedReadyApp(t, ownerId, "vault", "private", 101);
    const unlistedApp = await seedReadyApp(t, ownerId, "hidden-gem", "unlisted", 102);
    const publicApp = await seedReadyApp(t, ownerId, "public-app", "public", 103);
    for (const f of ["priv_ipa", "prev_ipa", "pub_ipa", "private_upload"])
      fileOwners.set(f, ownerId);

    await t.run(async (ctx) => {
      await ctx.db.insert("deployments", {
        appId: privateApp,
        platform: "ios",
        commitSha: "a1",
        type: "native",
        state: {
          kind: "success",
          runId: 1,
          updatedAt: 1000,
          artifacts: [{ fileId: "priv_ipa", name: "Vault.ipa" }],
        },
      });
      const previewId = await ctx.db.insert("previews", {
        appId: privateApp,
        slug: "branch-a",
        branch: "feat/a",
        hostname: "branch-a--vault.disposabl.xyz",
        state: { kind: "archived", siteUrl: "https://prev-a.convex.site", archivedAt: Date.now() },
      });
      await ctx.db.insert("deployments", {
        appId: privateApp,
        previewId,
        platform: "ios",
        commitSha: "b2",
        type: "native",
        state: {
          kind: "success",
          runId: 2,
          updatedAt: 2000,
          artifacts: [{ fileId: "prev_ipa", name: "Preview.ipa" }],
        },
      });
      await ctx.db.insert("deployments", {
        appId: publicApp,
        platform: "ios",
        commitSha: "c3",
        type: "native",
        state: {
          kind: "success",
          runId: 3,
          updatedAt: 3000,
          artifacts: [{ fileId: "pub_ipa", name: "Public.ipa" }],
        },
      });
    });

    expect(await t.query(api.apps.index.getPublic, { appId: privateApp })).toBeNull();
    await owner.mutation(api.apps.index.inviteMember, {
      appId: privateApp,
      email: "reader@example.com",
      role: "read",
    });
    const gate = await t.query(api.apps.index.getPublic, { appId: privateApp });
    expect(gate).toEqual({ kind: "invite_gate", appId: privateApp, visibility: "private" });
    expect("name" in (gate as Record<string, unknown>)).toBe(false);
    expect("iconUrl" in (gate as Record<string, unknown>)).toBe(false);
    expect(await stranger.query(api.apps.index.getPublic, { appId: privateApp })).toBeNull();

    const unlistedView = await t.query(api.apps.index.getPublic, { appId: unlistedApp });
    expect(unlistedView?.kind).toBe("app");
    if (unlistedView?.kind === "app") {
      expect(unlistedView.summary.app.github).toBeUndefined();
      expect(unlistedView.summary.app.convex).toBeUndefined();
      expect(unlistedView.summary.app.packageName).toBeUndefined();
    }
    expect(await t.query(api.apps.index.getBySlug, { slug: "hidden-gem" })).toBeNull();
    expect((await t.query(api.apps.index.showcase, {})).map((s) => s.app.appId)).toEqual([
      publicApp,
    ]);

    await expect(
      t.action(api.files.getFile, { fileId: "priv_ipa", appId: privateApp }),
    ).rejects.toThrow("Sign in to download this build.");
    await expect(
      stranger.action(api.files.getFile, { fileId: "priv_ipa", appId: privateApp }),
    ).rejects.toThrow("Build unavailable.");
    expect(await reader.action(api.files.getFile, { fileId: "priv_ipa", appId: privateApp })).toBe(
      `https://signed.example/${ownerId}/priv_ipa`,
    );
    await expect(
      reader.action(api.files.getFile, { fileId: "prev_ipa", appId: privateApp }),
    ).rejects.toThrow("Build unavailable.");
    expect(await t.action(api.files.getFile, { fileId: "pub_ipa", appId: publicApp })).toBe(
      `https://signed.example/${ownerId}/pub_ipa`,
    );
    await expect(
      t.action(api.files.getFile, { fileId: "private_upload", appId: publicApp }),
    ).rejects.toThrow("Build unavailable.");
  });

  test("deleteAccount isolates users, blocks in-flight flows, and purgeAccount is idempotent", async () => {
    vi.useFakeTimers();
    const { t } = setupTest();
    const [victimId, otherId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", {}),
      await ctx.db.insert("users", {}),
    ]);
    const [victim, other] = await Promise.all([signIn(t, victimId), signIn(t, otherId)]);
    await t.runInComponent("authPassword", async (ctx) => {
      await ctx.db.insert("passwords", {
        userId: victimId,
        passwordHashPHC: "$argon2id$v=19$m=19456,t=2,p=1$v$h",
      });
      await ctx.db.insert("passwords", {
        userId: otherId,
        passwordHashPHC: "$argon2id$v=19$m=19456,t=2,p=1$o$h",
      });
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: victimId,
      name: "V",
      hash: "h-v",
      resource: `${SITE_URL}/mcp`,
      scopes: ["apps:read"],
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: otherId,
      name: "O",
      hash: "h-o",
      resource: `${SITE_URL}/mcp`,
      scopes: ["apps:read"],
    });
    const iconId = await t.run((ctx) =>
      ctx.storage.store(new Blob([PNG_BYTES], { type: "image/png" })),
    );
    const victimApp = await seedReadyApp(t, victimId, "v-app", "private", 301);
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", victimApp, { iconStorageId: iconId });
      await ctx.db.insert("connections", { userId: victimId });
    });
    const flowId = await t.mutation(internal.connections.internal.createFlow, {
      userId: victimId,
      provider: "convex",
      stateHash: "flow-1",
    });
    await t.mutation(internal.connections.internal.claimFlow, {
      provider: "convex",
      stateHash: "flow-1",
    });

    await victim.mutation(api.users.deleteAccount, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await t.run((ctx) => ctx.db.get("users", victimId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get("apps", victimApp))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", iconId))).toBeNull();
    expect(await t.query(components.auth.public.listSessions, { userId: victimId })).toEqual([]);
    const remainingPasswords = await t.runInComponent("authPassword", (ctx) =>
      ctx.db.query("passwords").collect(),
    );
    expect(remainingPasswords.map((p: { userId: string }) => p.userId)).toEqual([otherId]);
    expect(await t.query(components.mcp.grants.list, { userId: victimId })).toEqual([]);
    await expect(
      t.mutation(internal.connections.internal.saveFlow, {
        flowId,
        connection: { convex: { teamId: 1, teamSlug: "acme", accessToken: "sealed" } },
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    expect(await t.run((ctx) => ctx.db.get("users", otherId))).not.toBeNull();
    expect(await t.query(components.auth.public.listSessions, { userId: otherId })).toHaveLength(1);
    expect(await t.query(components.mcp.grants.list, { userId: otherId })).toHaveLength(1);
    expect(await other.query(api.users.me, {})).not.toBeNull();

    const idemUser = await t.run((ctx) => ctx.db.insert("users", {}));
    await signIn(t, idemUser);
    await signIn(t, idemUser);
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: idemUser,
      name: "CLI",
      hash: "h-i",
      resource: `${SITE_URL}/mcp`,
      scopes: ["apps:read"],
    });
    expect(await t.mutation(internal.users.purgeAccount, { userId: idemUser })).toEqual({
      deleted: true,
      revokedSessions: 2,
      revokedGrants: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.mutation(internal.users.purgeAccount, { userId: idemUser })).toEqual({
      deleted: true,
      revokedSessions: 0,
      revokedGrants: 0,
    });
  });

  test("sanitizeSvgIcon and parseIconDataUrl reject XSS and invalid icon payloads", () => {
    const cleanSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>';
    expect(sanitizeSvgIcon(` ${cleanSvg} `)).toBe(cleanSvg);
    expect(() => sanitizeSvgIcon("<div>no</div>")).toThrow(/valid <svg>/i);
    expect(() =>
      sanitizeSvgIcon('<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>'),
    ).toThrow(/cannot contain scripts/i);
    expect(() => sanitizeSvgIcon('<svg viewBox="0 0 10 10" onload="alert(1)"></svg>')).toThrow(
      /cannot contain scripts/i,
    );
    expect(() =>
      sanitizeSvgIcon('<svg viewBox="0 0 10 10"><image href="https://evil.test/x.png"/></svg>'),
    ).toThrow(/cannot contain scripts/i);
    for (const bad of [
      '<svg viewBox="0 0 10 10"><use href="#x"/></svg>',
      '<svg viewBox="0 0 10 10"><animate attributeName="x" from="0" to="1"/></svg>',
      '<svg viewBox="0 0 10 10"><set attributeName="fill" to="red"/></svg>',
      '<svg viewBox="0 0 10 10"><foreignObject width="5" height="5"></foreignObject></svg>',
      '<?xml-stylesheet type="text/xsl" href="e.xsl"?><svg viewBox="0 0 10 10"></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 10 10"></svg>',
      '<svg viewBox="0 0 10 10"><rect fill="url(https://evil.test/x)"/></svg>',
      '<svg viewBox="0 0 10 10"><rect filter="u\\72 l(https://evil.test/x)"/></svg>',
      '<svg viewBox="0 0 10 10"><rect fill="&#x6a;avascript:alert(1)"/></svg>',
    ]) {
      expect(() => sanitizeSvgIcon(bad)).toThrow(/cannot contain scripts/i);
    }
    const gradSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0%" stop-color="#f00"/></linearGradient></defs><rect fill="url( #g )"/></svg>';
    expect(sanitizeSvgIcon(gradSvg)).toBe(gradSvg);
    expect(parseIconDataUrl(toDataUrl("image/png", PNG_BYTES)).contentType).toBe("image/png");
    expect(parseIconDataUrl(toDataUrl("image/jpeg", JPEG_BYTES)).contentType).toBe("image/jpeg");
    expect(parseIconDataUrl(toDataUrl("image/webp", WEBP_BYTES)).contentType).toBe("image/webp");
    expect(() => parseIconDataUrl("not-a-data-url")).toThrow(/data URL/i);
    expect(() => parseIconDataUrl(toDataUrl("image/gif", PNG_BYTES))).toThrow(
      /PNG, JPEG, WebP, or SVG/i,
    );
    expect(() => parseIconDataUrl(toDataUrl("image/png", new Uint8Array([1, 2, 3, 4])))).toThrow(
      /valid PNG, JPEG, WebP, or SVG/i,
    );
    expect(() =>
      parseIconDataUrl(
        toDataUrl(
          "image/svg+xml",
          new TextEncoder().encode('<svg viewBox="0 0 10 10"><script>x()</script></svg>'),
        ),
      ),
    ).toThrow(/cannot contain scripts/i);
  });

  test("domain normalization rejects reserved hosts and verified domains refuse removal", async () => {
    expect(() => normalizeDomain("app.disposabl.xyz")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.site")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.domains")).toThrow(/reserved/i);
    expect(() => normalizeDomain("127.0.0.1")).toThrow(/valid domain/i);

    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = await signIn(t, userId);
    const appId = await seedReadyApp(t, userId, "orbit", "private", 501);
    const cxToken = await sealSecret(userId, "convex:42", "team:acme|secret");
    await t.run((ctx) =>
      ctx.db.insert("connections", {
        userId,
        convex: { teamId: 42, teamSlug: "acme", accessToken: cxToken },
      }),
    );

    let verified = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details"))
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url.endsWith("/custom_domains")) {
        return Response.json({
          domains: [
            {
              creationTime: 1700000000000,
              deploymentName: "prod-orbit",
              requestDestination: "convexSite",
              domain: "locked.example.com",
              verificationTime: verified ? 1700000095000 : null,
            },
          ],
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const linked = await authed.action(api.domains.index.link, {
      appId,
      domain: "locked.example.com",
    });
    expect(linked.status).toBe("unverified");
    verified = true;
    await expect(
      authed.action(api.domains.index.remove, { appId, domainId: linked.domainId }),
    ).rejects.toThrow(/verified domains cannot be deleted/i);
    expect((await authed.query(api.domains.index.list, { appId }))?.domains[0]?.status).toBe(
      "verified",
    );
  });

  test("OAuth callback rejects expired or malformed state without outbound calls", async () => {
    const { t } = setupTest();
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const expired = await t.fetch(
      "/webhooks/connections/github?code=gh-code&state=11111111-2222-3333-4444-555555555555",
    );
    expect(expired.status).toBe(403);
    expect(await expired.text()).toContain("expired");
    expect(
      (await t.fetch("/webhooks/connections/github?code=gh-code&state=not-a-uuid")).status,
    ).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("getActiveStreams enforces thread ownership and includeStreams: false returns empty deltas", async () => {
    const { t } = setupTest();
    const ownerId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherId = await t.run((ctx) => ctx.db.insert("users", {}));
    const owner = await signIn(t, ownerId);
    const other = await signIn(t, otherId);
    const { threadId, streamId } = await t.runInComponent("agent/agent", async (ctx) => {
      const threadId = await ctx.db.insert("threads", { userId: ownerId, status: "active" });
      const streamId = await ctx.db.insert("streamingMessages", {
        threadId,
        userId: ownerId,
        order: 0,
        stepOrder: 0,
        format: "UIMessageChunk",
        state: { kind: "streaming", lastHeartbeat: Date.now() },
      });
      await ctx.db.insert("streamDeltas", {
        streamId,
        start: 0,
        end: 1,
        parts: [{ type: "text-delta", id: "t0", delta: "secret-token" }],
      });
      return { threadId: String(threadId), streamId: String(streamId) };
    });

    expect(
      await t.query(api.agent.index.getActiveStreams, {
        threadId,
        streamArgs: { kind: "list", startOrder: 0 },
      }),
    ).toEqual({ kind: "list", messages: [] });
    expect(
      await other.query(api.agent.index.getActiveStreams, {
        threadId,
        streamArgs: { kind: "list", startOrder: 0 },
      }),
    ).toEqual({ kind: "list", messages: [] });
    expect(
      await other.query(api.agent.index.getActiveStreams, {
        threadId,
        streamArgs: { kind: "deltas", cursors: [{ streamId, cursor: 0 }] },
      }),
    ).toEqual({ kind: "deltas", deltas: [] });

    const ownerList = await owner.query(api.agent.index.getActiveStreams, {
      threadId,
      streamArgs: { kind: "list", startOrder: 0 },
    });
    expect(ownerList.kind).toBe("list");
    expect(ownerList.kind === "list" && ownerList.messages.map((m) => m.streamId)).toEqual([
      streamId,
    ]);

    const ownerDeltas = await owner.query(api.agent.index.getActiveStreams, {
      threadId,
      streamArgs: { kind: "deltas", cursors: [{ streamId, cursor: 0 }] },
    });
    expect(ownerDeltas.kind).toBe("deltas");
    expect(ownerDeltas.kind === "deltas" && ownerDeltas.deltas).toHaveLength(1);

    const history = await owner.query(api.agent.index.getMessages, {
      threadId,
      paginationOpts: { numItems: 10, cursor: null },
      streamArgs: { kind: "list", startOrder: 0 },
      includeStreams: false,
    });
    expect(history.streams).toEqual({ kind: "deltas", deltas: [] });
  });
});
