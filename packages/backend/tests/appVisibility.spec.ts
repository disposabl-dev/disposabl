import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import workpoolTest from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { collectAppleSecrets } from "../convex/lib/apple";
import { sealSecret } from "../convex/lib/core";
import { collectGoogleSecrets } from "../convex/lib/google";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");

  const primaryEmails = new Map<string, string>();
  const fileOwners = new Map<string, string>();
  const signedDownloads: Array<{ fileId: string; userId: string }> = [];

  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("authEmail", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./verifiedEmails.ts": async () => ({
      getPrimaryEmail: queryGeneric({
        args: { userId: v.string() },
        handler: async (_ctx, { userId }) => primaryEmails.get(userId) ?? null,
      }),
      deleteAllForUser: mutationGeneric({
        args: { userId: v.string() },
        handler: async (_ctx, { userId }) => {
          primaryEmails.delete(userId);
          return null;
        },
      }),
    }),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      getFileUrl: queryGeneric({
        args: { fileId: v.string(), userId: v.string() },
        handler: async (_ctx, { fileId, userId }) => {
          const owner = fileOwners.get(fileId);
          if (!owner || owner !== userId) throw new Error("Not found");
          signedDownloads.push({ fileId, userId });
          return `https://signed.example/${userId}/${fileId}`;
        },
      }),
      deleteFiles: mutationGeneric({
        args: { fileIds: v.array(v.string()), userId: v.string() },
        handler: async (_ctx, { fileIds }) => fileIds.length,
      }),
    }),
  });

  return { t, primaryEmails, fileOwners, signedDownloads };
}

async function seedReadyApp(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  opts: {
    name?: string;
    slug?: string;
    visibility?: "private" | "unlisted" | "public";
    repoId?: number;
    projectId?: number;
    stateKind?: "ready" | "creating_github";
  } = {},
) {
  const slug = opts.slug ?? "orbit-notes";
  const repoId = opts.repoId ?? 4201;
  const projectId = opts.projectId ?? 9201;
  const cxToken = await sealSecret(userId, "convex:42", "team:acme|token");
  return t.run(async (ctx) => {
    const existingConn = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!existingConn) {
      await ctx.db.insert("connections", {
        userId,
        github: { owner: "acme-org", installationId: "101", member: { id: 7, login: "owner" } },
        convex: { teamId: 42, teamSlug: "acme", accessToken: cxToken },
      });
    }
    const appId = await ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: opts.name ?? "Orbit Notes",
      platforms: ["web", "ios", "android"],
      features: ["authentication"],
      visibility: opts.visibility ?? "private",
      state:
        opts.stateKind === "creating_github"
          ? {
              kind: "creating_github",
              slug,
              slugAttempt: 1,
              githubOwner: "acme-org",
              githubInstallationId: "101",
              convexTeamId: 42,
              retryCount: 0,
              opSeq: 1,
              deadlineAt: Date.now() + 60_000,
            }
          : {
              kind: "ready",
              slug,
              github: {
                owner: "acme-org",
                repoName: slug,
                repositoryId: repoId,
                installationId: "101",
              },
              convex: {
                teamId: 42,
                projectId,
                deploymentName: `prod-${slug}`,
                siteUrl: `https://prod-${slug}.convex.site`,
              },
              readyAt: Date.now(),
            },
    });
    return { appId, slug, repoId, projectId };
  });
}

describe("v2 app visibility, invites, showcase, and download authorization", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    })) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.restoreAllMocks();
  });

  test("private invite gate, verified-email read/write permissions, and sanitized data", async () => {
    const { t, primaryEmails, fileOwners } = setupTest();
    const { ownerId, readerId, writerId, strangerId, unverifiedId } = await t.run(async (ctx) => ({
      ownerId: await ctx.db.insert("users", { provider: "google", verifiedEmail: "owner@example.com" }),
      readerId: await ctx.db.insert("users", { provider: "google", verifiedEmail: "Reader@Example.com" }),
      writerId: await ctx.db.insert("users", {}),
      strangerId: await ctx.db.insert("users", { provider: "google", verifiedEmail: "stranger@example.com" }),
      unverifiedId: await ctx.db.insert("users", {}),
    }));
    primaryEmails.set(writerId, "writer@example.com");

    const owner = t.withIdentity({ subject: ownerId });
    const reader = t.withIdentity({ subject: readerId });
    const writer = t.withIdentity({ subject: writerId });
    const stranger = t.withIdentity({ subject: strangerId });
    const unverified = t.withIdentity({ subject: unverifiedId });

    const { appId } = await seedReadyApp(t, ownerId, { name: "Secret Vault", slug: "secret-vault" });
    fileOwners.set("prod_ios_file", ownerId);
    fileOwners.set("prev_ios_file", ownerId);

    // Seed a successful production web + iOS deployment, a failed android deployment, and an archived preview
    const previewId = await t.run(async (ctx) => {
      await ctx.db.insert("deployments", {
        appId,
        platform: "web",
        commitSha: "aaa111",
        type: "native",
        state: {
          kind: "success",
          runId: 1,
          updatedAt: 2000,
          url: "https://secret-vault.disposabl.xyz",
        },
      });
      await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "aaa111",
        type: "native",
        state: {
          kind: "success",
          runId: 2,
          updatedAt: 2100,
          artifacts: [{ fileId: "prod_ios_file", name: "SecretVault.ipa" }],
        },
      });
      await ctx.db.insert("deployments", {
        appId,
        platform: "android",
        commitSha: "aaa111",
        type: "native",
        state: {
          kind: "error",
          runId: 3,
          updatedAt: 2200,
          errorMessage: "Gradle error",
        },
      });
      const pId = await ctx.db.insert("previews", {
        appId,
        slug: "pr-12-dark-mode",
        branch: "feat/dark-mode",
        hostname: "pr-12-dark-mode--secret-vault.disposabl.xyz",
        state: {
          kind: "archived",
          siteUrl: "https://preview-12.convex.site",
          archivedAt: Date.now() - 10_000,
        },
      });
      await ctx.db.insert("deployments", {
        appId,
        previewId: pId,
        platform: "ios",
        commitSha: "bbb222",
        type: "native",
        state: {
          kind: "success",
          runId: 4,
          updatedAt: 3100,
          artifacts: [{ fileId: "prev_ios_file", name: "Preview.ipa" }],
        },
      });
      return pId;
    });

    // 1. Private with 0 invites -> logged-out & stranger get null
    expect(await t.query(api.apps.index.getPublic, { appId })).toBeNull();
    expect(await stranger.query(api.apps.index.getPublic, { appId })).toBeNull();
    expect(await t.query(api.apps.index.showcase, {})).toEqual([]);

    // 2. Owner cannot invite themselves; invalid email rejected
    await expect(
      owner.mutation(api.apps.index.inviteMember, { appId, email: "OWNER@example.com", role: "read" }),
    ).rejects.toThrow("already own");
    await expect(
      owner.mutation(api.apps.index.inviteMember, { appId, email: "not-an-email", role: "read" }),
    ).rejects.toThrow("valid email");

    // 3. Invite reader (case-insensitive email) and writer
    const readerMember = await owner.mutation(api.apps.index.inviteMember, {
      appId,
      email: "  reader@example.com ",
      role: "read",
    });
    const writerMember = await owner.mutation(api.apps.index.inviteMember, {
      appId,
      email: "writer@example.com",
      role: "write",
    });
    expect(readerMember.email).toBe("reader@example.com");
    expect(writerMember.role).toBe("write");
    expect(await owner.query(api.apps.index.listMembers, { appId })).toHaveLength(2);

    // 4. Logged-out visitor now sees ONLY the invite gate (name + iconUrl, zero leaked data)
    const gate = await t.query(api.apps.index.getPublic, { appId });
    expect(gate).toEqual({
      kind: "invite_gate",
      appId,
      name: "Secret Vault",
      visibility: "private",
    });
    // Stranger and unverified signed-in users still get null (no existence leak)
    expect(await stranger.query(api.apps.index.getPublic, { appId })).toBeNull();
    expect(await unverified.query(api.apps.index.getPublic, { appId })).toBeNull();

    // 5. Logged-in reader automatically sees app in list with access: "read", zero github/convex/packageName/previews/failed deps
    const readerList = await reader.query(api.apps.index.list, {});
    expect(readerList).toHaveLength(1);
    const readEntry = readerList[0]!;
    expect(readEntry.app.access).toBe("read");
    expect(readEntry.app.github).toBeUndefined();
    expect(readEntry.app.convex).toBeUndefined();
    expect(readEntry.app.packageName).toBeUndefined();
    expect(readEntry.previewCount).toBe(0);
    expect(readEntry.deployments.map((d) => d.platform).sort()).toEqual(["ios", "web"]);
    const readerBySlug = await reader.query(api.apps.index.getBySlug, { slug: readEntry.app.slug });
    expect(readerBySlug?.app.access).toBe("read");
    expect(readerBySlug?.app.github).toBeUndefined();
    expect(readerBySlug?.deployments.map((d) => d.platform).sort()).toEqual(["ios", "web"]);
    expect(await stranger.query(api.apps.index.getBySlug, { slug: readEntry.app.slug })).toBeNull();
    expect(await reader.query(api.previews.index.list, { appId })).toEqual([]);
    expect(await reader.query(api.apps.index.listMembers, { appId })).toEqual([]);
    await expect(
      reader.action(api.previews.index.resume, { previewId }),
    ).rejects.toThrow("Preview not found");

    // 6. Logged-in writer sees app with access: "write", zero github/convex/packageName, full deployments + previews (siteUrl stripped)
    const writerList = await writer.query(api.apps.index.list, {});
    expect(writerList).toHaveLength(1);
    const writeEntry = writerList[0]!;
    expect(writeEntry.app.access).toBe("write");
    expect(writeEntry.app.github).toBeUndefined();
    expect(writeEntry.app.convex).toBeUndefined();
    expect(writeEntry.app.packageName).toBeUndefined();
    expect(writeEntry.deployments.map((d) => d.platform).sort()).toEqual(["android", "ios", "web"]);
    const writerBySlug = await writer.query(api.apps.index.getBySlug, { slug: writeEntry.app.slug });
    expect(writerBySlug?.app.access).toBe("write");
    expect(writerBySlug?.deployments.map((d) => d.platform).sort()).toEqual(["android", "ios", "web"]);

    const writerPreviews = await writer.query(api.previews.index.list, { appId });
    expect(writerPreviews).toHaveLength(1);
    expect(writerPreviews[0]!.preview.status).toBe("archived");
    expect(writerPreviews[0]!.preview.siteUrl).toBeUndefined();

    // Writer can resume archived preview using owner's Convex connection without seeing owner tokens
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") {
        return jsonRes({ type: "teamToken", teamId: 42 });
      }
      if (url === "https://api.convex.dev/v1/projects/9201/list_deployments?deploymentType=preview") {
        return jsonRes([
          { id: 1, name: "preview-12", projectId: 9201, deploymentType: "preview" },
        ]);
      }
      if (url === "https://preview-12.convex.cloud/api/v1/unpause_deployment" && init?.method === "POST") {
        return jsonRes({});
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    const resumed = await writer.action(api.previews.index.resume, { previewId });
    expect(resumed.preview.status).toBe("published");
    expect(resumed.preview.siteUrl).toBeUndefined();

    // Writer cannot change visibility, invite, or delete
    await expect(
      writer.action(api.apps.index.update, { appId, visibility: "public" }),
    ).rejects.toThrow("App not found");
    await expect(
      writer.mutation(api.apps.index.inviteMember, { appId, email: "x@example.com", role: "read" }),
    ).rejects.toThrow("App not found");

    // 7. Download authorization for private app
    await expect(
      t.action(api.files.getFile, { fileId: "prod_ios_file", appId }),
    ).rejects.toThrow("Sign in to download this build.");
    await expect(
      stranger.action(api.files.getFile, { fileId: "prod_ios_file", appId }),
    ).rejects.toThrow("Build unavailable.");
    expect(await reader.action(api.files.getFile, { fileId: "prod_ios_file", appId })).toBe(
      `https://signed.example/${ownerId}/prod_ios_file`,
    );
    // Read-only member cannot download preview build
    await expect(
      reader.action(api.files.getFile, { fileId: "prev_ios_file", appId }),
    ).rejects.toThrow("Build unavailable.");
    // Write collaborator CAN download preview build
    expect(await writer.action(api.files.getFile, { fileId: "prev_ios_file", appId })).toBe(
      `https://signed.example/${ownerId}/prev_ios_file`,
    );

    // 8. Pushing newer building/error builds must NOT hide the latest successful release for read-only visitors
    await t.run(async (ctx) => {
      await ctx.db.insert("deployments", {
        appId,
        platform: "web",
        commitSha: "ddd444",
        type: "native",
        state: { kind: "building", runId: 20, updatedAt: 9000, staleAt: 99_000 },
      });
      await ctx.db.insert("deployments", {
        appId,
        platform: "ios",
        commitSha: "ddd444",
        type: "native",
        state: { kind: "error", runId: 21, updatedAt: 9100, errorMessage: "Xcode error" },
      });
    });
    const readerAfterPush = await reader.query(api.apps.index.list, {});
    expect(readerAfterPush[0]!.deployments.map((d) => `${d.platform}:${d.status}`).sort()).toEqual([
      "ios:success",
      "web:success",
    ]);
    const readerDepsList = await reader.query(api.deployments.index.list, { appId });
    expect(readerDepsList.map((d) => `${d.platform}:${d.status}`).sort()).toEqual([
      "ios:success",
      "web:success",
    ]);

    // 9. Preview artifact download still works even when >200 production deployment rows exist
    await t.run(async (ctx) => {
      for (let i = 0; i < 205; i++) {
        await ctx.db.insert("deployments", {
          appId,
          platform: "web",
          commitSha: `prod_bulk_${String(i).padStart(4, "0")}`,
          type: "native",
          state: { kind: "success", runId: 100 + i, updatedAt: 10_000 + i },
        });
      }
    });
    expect(await writer.action(api.files.getFile, { fileId: "prev_ios_file", appId })).toBe(
      `https://signed.example/${ownerId}/prev_ios_file`,
    );

    // 10. Disabling Google & Apple Sign-In preserves saved app credentials and separates enabled state from stored keys
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", ownerId))
        .unique();
      if (conn) {
        await ctx.db.patch("connections", conn._id, {
          googleAuth: {
            clientId: "acct-google-client-id",
            clientSecret: await sealSecret(ownerId, "account:googleAuth", "acct-secret-value"),
          },
        });
      }
    });
    await owner.action(api.connections.index.setApp, {
      appId,
      googleAuth: { clientId: "app-google-client-id", clientSecret: "app-secret-value" },
      appleAuth: {
        servicesId: "dev.secret.auth",
        teamId: "TEAM123456",
        keyId: "KEY1234567",
        privateKey: "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----",
      },
      sync: false,
    });
    const beforeDisable = await owner.query(api.connections.index.getApp, { appId });
    expect(beforeDisable?.googleAuth).toEqual({
      ready: true,
      source: "app",
      clientId: "app-google-client-id",
    });
    expect(beforeDisable?.appleAuth).toEqual({
      ready: true,
      source: "app",
      servicesId: "dev.secret.auth",
    });
    await owner.action(api.connections.index.setApp, {
      appId,
      googleAuthDisabled: true,
      appleAuthDisabled: true,
      sync: false,
    });
    const afterDisable = await owner.query(api.connections.index.getApp, { appId });
    expect(afterDisable?.googleAuth).toEqual({
      ready: false,
      source: "app",
      clientId: "app-google-client-id",
    });
    expect(afterDisable?.appleAuth).toEqual({
      ready: false,
      source: "app",
      servicesId: "dev.secret.auth",
    });
    // Regular syncApp (clearUnconfiguredAuth: false) still clears AUTH_* vars when disabled
    const disabledCtx = await t.query(internal.connections.internal.getAppContext, { userId: ownerId, appId });
    const disabledApple = await collectAppleSecrets(ownerId, disabledCtx!.app, disabledCtx!.account, disabledCtx!.appConn, {
      iap: false,
      clearUnconfiguredAuth: false,
    });
    expect(disabledApple.cx).toEqual([
      ["AUTH_APPLE_CLIENT_ID", null],
      ["AUTH_APPLE_TEAM_ID", null],
      ["AUTH_APPLE_KEY_ID", null],
      ["AUTH_APPLE_PRIVATE_KEY", null],
    ]);
    const disabledGoogle = await collectGoogleSecrets(ownerId, disabledCtx!.app, disabledCtx!.account, disabledCtx!.appConn, {
      iap: false,
      clearUnconfiguredAuth: false,
      clearRemovedKeystore: false,
    });
    expect(disabledGoogle.cx).toEqual([
      ["AUTH_GOOGLE_CLIENT_ID", null],
      ["AUTH_GOOGLE_CLIENT_SECRET", null],
    ]);
    await owner.action(api.connections.index.setApp, {
      appId,
      googleAuthDisabled: false,
      appleAuthDisabled: false,
      sync: false,
    });
    const afterReenable = await owner.query(api.connections.index.getApp, { appId });
    expect(afterReenable?.googleAuth.ready).toBe(true);
    expect(afterReenable?.googleAuth.source).toBe("app");
    expect(afterReenable?.appleAuth.ready).toBe(true);
    expect(afterReenable?.appleAuth.source).toBe("app");
    expect(afterReenable?.appleAuth.servicesId).toBe("dev.secret.auth");
    const reenabledCtx = await t.query(internal.connections.internal.getAppContext, { userId: ownerId, appId });
    const reenabledApple = await collectAppleSecrets(ownerId, reenabledCtx!.app, reenabledCtx!.account, reenabledCtx!.appConn, {
      iap: false,
      clearUnconfiguredAuth: false,
    });
    expect(reenabledApple.cx.map(([k]) => k)).toEqual([
      "AUTH_APPLE_CLIENT_ID",
      "AUTH_APPLE_TEAM_ID",
      "AUTH_APPLE_KEY_ID",
      "AUTH_APPLE_PRIVATE_KEY",
    ]);
    const reenabledGoogle = await collectGoogleSecrets(ownerId, reenabledCtx!.app, reenabledCtx!.account, reenabledCtx!.appConn, {
      iap: false,
      clearUnconfiguredAuth: false,
      clearRemovedKeystore: false,
    });
    expect(reenabledGoogle.cx).toEqual([
      ["AUTH_GOOGLE_CLIENT_ID", "app-google-client-id"],
      ["AUTH_GOOGLE_CLIENT_SECRET", "app-secret-value"],
    ]);

    // 11. Removing member revokes access immediately
    await owner.mutation(api.apps.index.removeMember, { appId, memberId: readerMember.memberId });
    expect(await reader.query(api.apps.index.list, {})).toEqual([]);
    await expect(
      reader.action(api.files.getFile, { fileId: "prod_ios_file", appId }),
    ).rejects.toThrow("Build unavailable.");
  });

  test("unlisted vs public showcase, opaque appId access, non-artifact file rejection, and account purge", async () => {
    const { t, primaryEmails, fileOwners } = setupTest();
    const { ownerId, inviteeId } = await t.run(async (ctx) => ({
      ownerId: await ctx.db.insert("users", { provider: "google", verifiedEmail: "builder@example.com" }),
      inviteeId: await ctx.db.insert("users", {}),
    }));
    primaryEmails.set(inviteeId, "fan@example.com");

    const owner = t.withIdentity({ subject: ownerId });
    const unlisted = await seedReadyApp(t, ownerId, {
      name: "Unlisted Gem",
      slug: "unlisted-gem",
      visibility: "unlisted",
      repoId: 5001,
      projectId: 6001,
    });
    const pubReady = await seedReadyApp(t, ownerId, {
      name: "Public Star",
      slug: "public-star",
      visibility: "public",
      repoId: 5002,
      projectId: 6002,
    });
    await seedReadyApp(t, ownerId, {
      name: "Still Creating",
      slug: "still-creating",
      visibility: "public",
      repoId: 5003,
      projectId: 6003,
      stateKind: "creating_github",
    });

    fileOwners.set("public_ipa", ownerId);
    fileOwners.set("private_chat_upload", ownerId);
    await t.run(async (ctx) => {
      await ctx.db.insert("deployments", {
        appId: pubReady.appId,
        platform: "ios",
        commitSha: "ccc333",
        type: "native",
        state: {
          kind: "success",
          runId: 10,
          updatedAt: 5000,
          artifacts: [{ fileId: "public_ipa", name: "PublicStar.ipa" }],
        },
      });
    });

    // Showcase ONLY contains ready public apps — unlisted and creating_github are excluded
    const showcase = await t.query(api.apps.index.showcase, {});
    expect(showcase).toHaveLength(1);
    expect(showcase[0]!.app.appId).toBe(pubReady.appId);
    expect(showcase[0]!.app.access).toBe("read");
    expect(showcase[0]!.app.github).toBeUndefined();
    expect(showcase[0]!.app.convex).toBeUndefined();
    expect(showcase[0]!.app.packageName).toBeUndefined();

    // Unlisted is reachable by opaque appId with sanitized read view, never by slug for non-owners
    const unlistedPublic = await t.query(api.apps.index.getPublic, { appId: unlisted.appId });
    expect(unlistedPublic?.kind).toBe("app");
    if (unlistedPublic?.kind === "app") {
      expect(unlistedPublic.summary.app.visibility).toBe("unlisted");
      expect(unlistedPublic.summary.app.github).toBeUndefined();
      expect(unlistedPublic.summary.app.convex).toBeUndefined();
      expect(unlistedPublic.summary.app.packageName).toBeUndefined();
    }
    expect(await t.query(api.apps.index.getBySlug, { slug: "unlisted-gem" })).toBeNull();

    // Logged-out visitor can download public production artifact, but NEVER an arbitrary owner fileId
    expect(await t.action(api.files.getFile, { fileId: "public_ipa", appId: pubReady.appId })).toBe(
      `https://signed.example/${ownerId}/public_ipa`,
    );
    await expect(
      t.action(api.files.getFile, { fileId: "private_chat_upload", appId: pubReady.appId }),
    ).rejects.toThrow("Build unavailable.");

    // Deleting an app purges all of its appMembers and domains rows
    await owner.mutation(api.apps.index.inviteMember, {
      appId: unlisted.appId,
      email: "fan@example.com",
      role: "read",
    });
    await t.run((ctx) =>
      ctx.db.insert("domains", {
        userId: ownerId,
        appId: unlisted.appId,
        hostname: "unlisted.example.com",
        apexDomain: "example.com",
        isApex: false,
        deploymentName: "unlisted-dep",
        state: { kind: "verified", verifiedAt: Date.now(), lastCheckedAt: Date.now() },
      }),
    );
    expect(await owner.query(api.apps.index.listMembers, { appId: unlisted.appId })).toHaveLength(1);
    const { deleteSeq } = await t.mutation(internal.apps.internal.beginDelete, {
      userId: ownerId,
      appId: unlisted.appId,
    });
    const purged = await t.mutation(internal.apps.internal.purgeRecords, {
      userId: ownerId,
      appId: unlisted.appId,
      deleteSeq,
    });
    expect(purged.done).toBe(true);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("appMembers")
          .withIndex("by_appId_and_email", (q) => q.eq("appId", unlisted.appId))
          .collect(),
      ),
    ).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("domains")
          .withIndex("by_appId_and_hostname", (q) => q.eq("appId", unlisted.appId))
          .collect(),
      ),
    ).toEqual([]);
  });

  test("visibility is required in the apps schema and defaults to private on startCreate", async () => {
    vi.useFakeTimers();
    try {
      const { t } = setupTest();
      const ownerId = await t.run((ctx) =>
        ctx.db.insert("users", { provider: "google", verifiedEmail: "owner@example.com" }),
      );
      const cxToken = await sealSecret(ownerId, "convex:42", "team:acme|token");
      await t.run((ctx) =>
        ctx.db.insert("connections", {
          userId: ownerId,
          github: { owner: "acme-org", installationId: "101", member: { id: 7, login: "owner" } },
          convex: { teamId: 42, teamSlug: "acme", accessToken: cxToken },
        }),
      );

      const owner = t.withIdentity({ subject: ownerId });
      const defaultApp = await owner.mutation(api.apps.index.startCreate, { name: "Default Private" });
      expect(defaultApp.visibility).toBe("private");
      const storedDefault = await t.run((ctx) => ctx.db.get("apps", defaultApp.appId));
      expect(storedDefault?.visibility).toBe("private");

      const unlistedApp = await owner.mutation(api.apps.index.startCreate, {
        name: "Explicit Unlisted",
        visibility: "unlisted",
      });
      expect(unlistedApp.visibility).toBe("unlisted");
      const storedUnlisted = await t.run((ctx) => ctx.db.get("apps", unlistedApp.appId));
      expect(storedUnlisted?.visibility).toBe("unlisted");

      // Direct insert without visibility is rejected by Convex schema validation
      await expect(
        t.run((ctx) =>
          ctx.db.insert("apps", {
            userId: ownerId,
            idempotencyKey: "missing-visibility",
            name: "No Visibility",
            platforms: ["web"],
            features: [],
            state: {
              kind: "creating_github",
              slug: "no-visibility",
              slugAttempt: 1,
              githubOwner: "acme-org",
              githubInstallationId: "101",
              convexTeamId: 42,
              retryCount: 0,
              opSeq: 1,
              deadlineAt: Date.now() + 60_000,
            },
          } as unknown as Parameters<typeof ctx.db.insert<"apps">>[1]),
        ),
      ).rejects.toThrow(/visibility/i);
    } finally {
      vi.useRealTimers();
    }
  });
});
