import { register as registerAgent } from "@convex-dev/agent/test";
import { registerAppleOauth } from "@convex-dev/auth/components/apple/test";
import {
  registerEmail,
  registerResendStub,
  sentEmails,
  stubEmailSender,
} from "@convex-dev/auth/components/email/test";
import { registerGoogleOauth } from "@convex-dev/auth/components/google/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { register as registerMcp } from "@convex-dev/mcp/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import filesSchema from "@disposabl/kit/server/files/schema.js";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import schema from "../convex/schema";

const modules = import.meta.glob([
  "../convex/**/*.{ts,js}",
  "!../convex/components/**",
  "!../convex/v2/components/**",
]);

const filesModules = import.meta.glob([
  "../node_modules/@disposabl/kit/server/files/*.ts",
  "../node_modules/@disposabl/kit/server/files/_generated/*.ts",
]);

const publishingModules = import.meta.glob("../convex/components/publishing/**/*.{ts,js}");

function setupTest() {
  const t = convexTest(schema, modules);
  registerCore(t);
  registerEmail(t);
  registerResendStub(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerUsername(t);
  registerMcp(t);
  registerAgent(t);
  registerStateMachines(t);
  t.registerComponent("files", filesSchema, filesModules);
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return t;
}

const DEFAULT_TTL = {
  accessTokenTtlSeconds: 1800,
  refreshInactivityTimeoutSeconds: 60 * 60 * 24 * 30,
  sessionMaxLifetimeSeconds: 60 * 60 * 24 * 90,
};

async function createSession(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  method = "emailPassword",
) {
  return t.mutation(components.auth.public._internal_dangerous_signIn, {
    userId,
    componentPath: "authPassword",
    claims: { method, profile: {} },
    ...DEFAULT_TTL,
  });
}

async function verifyEmailForUser(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  email: string,
) {
  const emailSender = await stubEmailSender(t);
  const started = await t
    .withRequestMetadata({ ip: "127.0.0.1" })
    .mutation(components.authEmail.challenge.signUp._internal_dangerous_start, {
      userId,
      email,
      emailSender,
      url: "https://example.convex.site/validate-email",
    });
  if (!started.success) {
    throw new Error(`Failed to start email verification: ${JSON.stringify(started.userError)}`);
  }
  const emails = await sentEmails(t);
  const latest = emails.at(-1);
  const body = latest?.text ?? latest?.html ?? "";
  const match = /[?&]code=([^&\s"'<>]+)/.exec(body);
  if (!match) {
    throw new Error(`Could not extract emailCode from sent email: ${body}`);
  }
  const completed = await t.mutation(components.authEmail.challenge.signUp.complete, {
    browserSecret: started.browserSecret,
    emailCode: decodeURIComponent(match[1]),
  });
  if (!completed.success) {
    throw new Error(`Failed to complete email verification: ${JSON.stringify(completed.userError)}`);
  }
}

describe("v2/users", () => {
  const savedCloudUrl = process.env.CONVEX_CLOUD_URL;

  beforeEach(() => {
    process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedCloudUrl === undefined) delete process.env.CONVEX_CLOUD_URL;
    else process.env.CONVEX_CLOUD_URL = savedCloudUrl;
  });

  test("me returns null when unauthenticated or when user doc is missing", async () => {
    const t = setupTest();
    expect(await t.query(api.v2.users.me, {})).toBeNull();

    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const tokens = await createSession(t, userId);
    const authed = t.withIdentity(sessionIdentity(tokens));

    await t.run((ctx) => ctx.db.delete("users", userId));
    expect(await authed.query(api.v2.users.me, {})).toBeNull();
  });

  test("me resolves profile for email/password, legacy username, and OAuth users", async () => {
    const t = setupTest();

    // 1. Email/password user
    const emailUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    await verifyEmailForUser(t, emailUserId, "alice@example.com");
    const emailTokens = await createSession(t, emailUserId, "emailPassword");
    expect(await t.withIdentity(sessionIdentity(emailTokens)).query(api.v2.users.me, {})).toEqual({
      userId: emailUserId,
      email: "alice@example.com",
      username: null,
      provider: null,
      label: "alice@example.com",
    });

    // 2. Legacy username user (no verified email)
    const usernameUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    await t.mutation(components.authUsername.public.setUsername, {
      userId: usernameUserId,
      username: "legacy_bob",
    });
    const usernameTokens = await createSession(t, usernameUserId, "usernamePassword");
    expect(
      await t.withIdentity(sessionIdentity(usernameTokens)).query(api.v2.users.me, {}),
    ).toEqual({
      userId: usernameUserId,
      email: null,
      username: "legacy_bob",
      provider: null,
      label: "legacy_bob",
    });

    // 3. Google OAuth user with verified email
    const googleUserId = await t.run((ctx) =>
      ctx.db.insert("users", { provider: "google", verifiedEmail: "carol@gmail.com" }),
    );
    const googleTokens = await createSession(t, googleUserId, "google");
    expect(await t.withIdentity(sessionIdentity(googleTokens)).query(api.v2.users.me, {})).toEqual({
      userId: googleUserId,
      email: "carol@gmail.com",
      username: null,
      provider: "google",
      label: "carol@gmail.com",
    });

    // 4. Apple OAuth user without verified email falls back to provider label
    const appleUserId = await t.run((ctx) => ctx.db.insert("users", { provider: "apple" }));
    const appleTokens = await createSession(t, appleUserId, "apple");
    expect(await t.withIdentity(sessionIdentity(appleTokens)).query(api.v2.users.me, {})).toEqual({
      userId: appleUserId,
      email: null,
      username: null,
      provider: "apple",
      label: "Apple account",
    });
  });

  test("deleteAccount rejects unauthenticated callers", async () => {
    const t = setupTest();
    await expect(t.mutation(api.v2.users.deleteAccount, {})).rejects.toThrow("Sign in required");
  });

  test("deleteAccount erases sessions, auth identities, files, MCP grants, agent threads, and app tables without affecting other users", async () => {
    const t = setupTest();

    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherUserId = await t.run((ctx) => ctx.db.insert("users", {}));

    // Multiple active Convex Auth v2 sessions for userId + one for otherUserId
    const session1 = await createSession(t, userId);
    const session2 = await createSession(t, userId);
    const otherSession = await createSession(t, otherUserId);
    const authed = t.withIdentity(sessionIdentity(session1));

    // Auth identity records across email, username, Google, and Apple
    await verifyEmailForUser(t, userId, "delete-me@example.com");
    await t.mutation(components.authUsername.public.setUsername, {
      userId,
      username: "delete_me",
    });
    await t.mutation(components.authGoogle.provider._internal_dangerous_createAccount, {
      userId,
      providerAccountId: "google-sub-123",
    });
    await t.mutation(components.authApple.provider._internal_dangerous_createAccount, {
      userId,
      providerAccountId: "apple-sub-456",
    });

    // User files in components.files with real attached blobs (for userId and otherUserId)
    const userUpload = await t.mutation(components.files.lib.generateUploadUrl, {
      userId,
      contentType: "text/plain",
    });
    const userFileStorageId = await t.runInComponent("files", (ctx) =>
      ctx.storage.store(new Blob(["private user file"], { type: userUpload.contentType })),
    );
    await t.mutation(components.files.lib.getFile, {
      userId,
      fileId: userUpload.fileId,
      storageId: userFileStorageId,
    });
    const otherUpload = await t.mutation(components.files.lib.generateUploadUrl, {
      userId: otherUserId,
      contentType: "text/plain",
    });
    const otherFileStorageId = await t.runInComponent("files", (ctx) =>
      ctx.storage.store(new Blob(["other user file"], { type: otherUpload.contentType })),
    );
    await t.mutation(components.files.lib.getFile, {
      userId: otherUserId,
      fileId: otherUpload.fileId,
      storageId: otherFileStorageId,
    });
    // Confirm the blob-backed file is readable BEFORE deletion
    expect(
      (await t.query(components.files.lib.fileInfo, { userId, fileId: userUpload.fileId })).contentType,
    ).toBe("text/plain");

    // MCP grants in components.mcp (2 for userId, 1 for otherUserId)
    await t.mutation(components.mcp.grants.createApiKey, {
      userId,
      name: "Key 1",
      hash: "hash-key-1",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:read"],
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId,
      name: "Key 2",
      hash: "hash-key-2",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:write"],
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: otherUserId,
      name: "Other Key",
      hash: "hash-other-key",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:read"],
    });

    // Agent threads in components.agent (1 for userId, 1 for otherUserId)
    const userThread = await t.mutation(components.agent.threads.createThread, {
      userId,
      title: "User chat",
    });
    const otherThread = await t.mutation(components.agent.threads.createThread, {
      userId: otherUserId,
      title: "Other chat",
    });

    // App tables, owned apps (with secrets/previews/deployments/domains/blobs), agentThreads, fxSessions/fxJournal, desktopRequests, sandboxes, and connectionFlows
    const seededBlobs = await t.run(async (ctx) => {
      const iconStorageId = await ctx.storage.store(new Blob(["icon"], { type: "image/png" }));
      const proofStorageId = await ctx.storage.store(new Blob(["proof"], { type: "image/png" }));
      const checkpointStorageId = await ctx.storage.store(new Blob(["ckpt"], { type: "application/octet-stream" }));
      const journalStorageId = await ctx.storage.store(new Blob(["journal"], { type: "application/octet-stream" }));

      const appId = await ctx.db.insert("apps", {
        userId,
        name: "My Private App",
        slug: "my-private-app",
        iconStorageId,
        platforms: ["web"],
        githubOwner: "alice",
        githubRepoName: "my-private-app",
        githubRepositoryId: 1001,
        convexProjectId: 2001,
      });
      await ctx.db.insert("appSecrets", {
        userId,
        appId,
        name: "SECRET_KEY",
        sealedValue: "sealed_123",
        target: "both",
        fingerprint: "fp_123",
        updatedAt: Date.now(),
      });
      const previewId = await ctx.db.insert("previews", {
        appId,
        previewSlug: "pr-1",
        hostname: "pr-1.example.dev",
        state: { kind: "published", publishedAt: Date.now() },
        proofs: [
          {
            storageId: proofStorageId,
            contentType: "image/png",
            label: "Home",
          },
        ],
      });
      await ctx.db.insert("deployments", {
        appId,
        previewId,
        environment: "preview",
        platform: "web",
        commitSha: "abc123",
        type: "ota",
        state: {
          kind: "success",
          runId: 1,
          runCreatedAt: Date.now(),
          url: "https://pr-1.example.dev",
          artifacts: [],
          updatedAt: Date.now(),
        },
      });
      await ctx.db.insert("appDomains", {
        userId,
        appId,
        hostname: "my-private-app.com",
        apexDomain: "my-private-app.com",
        isApex: true,
        routingMode: "gateway",
        source: "external",
        isPrimary: true,
        verificationToken: "tok_dom",
        state: {
          kind: "active",
          dnsRecords: [],
          convexSyncStatus: "synced",
          statusSummary: "Active",
          verifiedAt: Date.now(),
          lastCheckedAt: Date.now(),
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await ctx.db.insert("agentThreads", {
        userId,
        threadId: "fx-thread-1",
        state: { kind: "idle", stoppedThroughOrder: 0 },
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
      });
      await ctx.db.insert("fxSessions", {
        userId,
        threadId: "fx-thread-1",
        headCursor: null,
        checkpointStorageId,
      });
      await ctx.db.insert("fxJournal", {
        threadId: "fx-thread-1",
        seq: 1,
        idempotencyKey: "k1",
        storageId: journalStorageId,
      });
      await ctx.db.insert("desktopRequests", {
        publicKey: new Uint8Array([1, 2, 3]).buffer,
        proofHash: "proof_hash",
        codeHash: "code_hash",
        state: {
          kind: "approved",
          userId,
          sealed: new Uint8Array([4, 5, 6]).buffer,
          expiresAt: Date.now() + 60_000,
        },
      });
      await ctx.db.insert("cubicleSandboxes", {
        ownerId: userId,
        key: "default",
        boxId: "box_1",
        boxName: "box-name",
        status: "running",
        updatedAt: Date.now(),
      });
      await ctx.db.insert("connections", { userId });
      await ctx.db.insert("storeAccounts", { userId, token: "store-tok-1" });
      await ctx.db.insert("domainSearchRateLimits", {
        userId,
        windowTimestamps: [Date.now()],
        dayKey: "2026-12-24",
        dayCount: 1,
        updatedAt: Date.now(),
      });

      // Other user's app and tables must remain untouched
      await ctx.db.insert("apps", {
        userId: otherUserId,
        name: "Other User App",
        slug: "other-user-app",
        platforms: ["web"],
        githubOwner: "bob",
        githubRepoName: "other-user-app",
        githubRepositoryId: 1002,
        convexProjectId: 2002,
      });
      await ctx.db.insert("connections", { userId: otherUserId });
      await ctx.db.insert("storeAccounts", { userId: otherUserId, token: "store-tok-other" });

      return { iconStorageId, proofStorageId, checkpointStorageId, journalStorageId };
    });

    // Pending OAuth connection flow for userId
    await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "github",
      stateHash: "pending-state-hash-1",
    });

    // Sanity check before deletion
    expect(await authed.query(api.auth.isAuthenticated, {})).toBe(true);
    expect(await authed.query(api.v2.users.me, {})).not.toBeNull();
    expect(await t.query(components.auth.public.listSessions, { userId })).toHaveLength(2);
    expect(await t.query(components.mcp.grants.list, { userId })).toHaveLength(2);

    // Execute user-initiated account deletion
    expect(await authed.mutation(api.v2.users.deleteAccount, {})).toBeNull();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // 1. Sessions revoked & tokens unusable
    expect(await t.query(components.auth.public.listSessions, { userId })).toEqual([]);
    expect(await authed.query(api.auth.isAuthenticated, {})).toBe(false);
    expect(await authed.query(api.v2.users.me, {})).toBeNull();
    expect(
      await t.withIdentity(sessionIdentity(session2)).query(api.v2.users.me, {}),
    ).toBeNull();
    expect(
      await t.mutation(components.auth.public.refresh, {
        refreshToken: session1.refreshToken,
        ...DEFAULT_TTL,
      }),
    ).toEqual({ kind: "noSession" });

    // 2. Auth identity components erased & email can be re-registered
    expect(await t.query(components.authEmail.verifiedEmails.getEmails, { userId })).toEqual([]);
    expect(await t.query(components.authEmail.verifiedEmails.getPrimaryEmail, { userId })).toBeNull();
    const reRegisteredUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    await verifyEmailForUser(t, reRegisteredUserId, "delete-me@example.com");
    expect(
      await t.query(components.authEmail.verifiedEmails.getPrimaryEmail, {
        userId: reRegisteredUserId,
      }),
    ).toBe("delete-me@example.com");
    expect(await t.query(components.authUsername.public.getUsername, { userId })).toBeNull();
    expect(
      await t.query(components.authUsername.public.getUserIdByUsername, { username: "delete_me" }),
    ).toBeNull();
    expect(
      await t.query(components.authGoogle.provider.getUserIdByAccount, {
        providerAccountId: "google-sub-123",
      }),
    ).toBeNull();
    expect(
      await t.query(components.authApple.provider.getUserIdByAccount, {
        providerAccountId: "apple-sub-456",
      }),
    ).toBeNull();

    // 3. Files metadata & underlying blob deleted
    await expect(
      t.query(components.files.lib.fileInfo, { userId, fileId: userUpload.fileId }),
    ).rejects.toThrow("File not found");
    expect(
      await t.runInComponent("files", (ctx) => ctx.db.system.get("_storage", userFileStorageId)),
    ).toBeNull();

    // 4. MCP grants revoked
    expect(await t.query(components.mcp.grants.list, { userId })).toEqual([]);

    // 5. Agent thread erased
    expect(
      await t.query(components.agent.threads.getThread, { threadId: userThread._id }),
    ).toBeNull();

    // 6. All user-owned app tables, owned apps/children, agent/fx tables, connectionFlows, desktopRequests, blobs & users doc deleted
    const remaining = await t.run(async (ctx) => ({
      user: await ctx.db.get("users", userId),
      apps: await ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      appSecrets: await ctx.db.query("appSecrets").collect(),
      previews: await ctx.db.query("previews").collect(),
      deployments: await ctx.db.query("deployments").collect(),
      appDomains: await ctx.db.query("appDomains").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      agentThreads: await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      fxSessions: await ctx.db.query("fxSessions").collect(),
      fxJournal: await ctx.db.query("fxJournal").collect(),
      connectionFlows: await ctx.db.query("connectionFlows").collect(),
      desktopRequests: await ctx.db.query("desktopRequests").collect(),
      cubicleSandboxes: await ctx.db.query("cubicleSandboxes").withIndex("by_ownerId_key", (q) => q.eq("ownerId", userId)).collect(),
      connections: await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .collect(),
      storeAccounts: await ctx.db
        .query("storeAccounts")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .collect(),
      rateLimits: await ctx.db
        .query("domainSearchRateLimits")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .collect(),
      blobs: await Promise.all([
        ctx.db.system.get("_storage", seededBlobs.iconStorageId),
        ctx.db.system.get("_storage", seededBlobs.proofStorageId),
        ctx.db.system.get("_storage", seededBlobs.checkpointStorageId),
        ctx.db.system.get("_storage", seededBlobs.journalStorageId),
      ]),
    }));
    expect(remaining).toEqual({
      user: null,
      apps: [],
      appSecrets: [],
      previews: [],
      deployments: [],
      appDomains: [],
      agentThreads: [],
      fxSessions: [],
      fxJournal: [],
      connectionFlows: [],
      desktopRequests: [],
      cubicleSandboxes: [],
      connections: [],
      storeAccounts: [],
      rateLimits: [],
      blobs: [null, null, null, null],
    });

    // 7. Other user's data (including uploaded file blob & owned app) is completely untouched
    expect(await t.query(components.auth.public.listSessions, { userId: otherUserId })).toHaveLength(
      1,
    );
    expect(
      await t.withIdentity(sessionIdentity(otherSession)).query(api.v2.users.me, {}),
    ).not.toBeNull();
    expect(await t.query(components.mcp.grants.list, { userId: otherUserId })).toHaveLength(1);
    expect(
      await t.query(components.agent.threads.getThread, { threadId: otherThread._id }),
    ).not.toBeNull();
    expect(
      await t.run((ctx) => ctx.db.get("users", otherUserId)),
    ).not.toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", otherUserId)).collect(),
      ),
    ).toHaveLength(1);
    expect(
      (await t.query(components.files.lib.fileInfo, { userId: otherUserId, fileId: otherUpload.fileId }))
        .contentType,
    ).toBe("text/plain");
  });

  test("in-flight OAuth connectionFlows cannot recreate credentials after deleteAccount", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const session = await createSession(t, userId);
    const authed = t.withIdentity(sessionIdentity(session));

    // Start and claim a Convex OAuth flow before deleting the account
    const claimedFlowId = await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "convex",
      stateHash: "claimed-hash-1",
    });
    await t.mutation(internal.connections.flows.claim, {
      provider: "convex",
      stateHash: "claimed-hash-1",
    });
    // Also leave a pending GitHub OAuth flow open
    await t.mutation(internal.connections.flows.start, {
      userId,
      provider: "github",
      stateHash: "pending-hash-2",
    });

    // User deletes their account
    await authed.mutation(api.v2.users.deleteAccount, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // Neither pending claim nor claimed save can succeed or recreate connections
    await expect(
      t.mutation(internal.connections.flows.claim, {
        provider: "github",
        stateHash: "pending-hash-2",
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    await expect(
      t.mutation(internal.connections.flows.save, {
        flowId: claimedFlowId,
        connection: {
          convex: { teamId: 42, teamSlug: "acme", sealedAccessToken: "sealed_tok" },
        },
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    // Even if a stale claimed flow row were somehow still present, save rejects a deleted user
    const orphanFlowId = await t.run((ctx) =>
      ctx.db.insert("connectionFlows", {
        userId,
        provider: "convex",
        state: { kind: "claimed", claimedAt: Date.now(), expiresAt: Date.now() + 60_000 },
      }),
    );
    await expect(
      t.mutation(internal.connections.flows.save, {
        flowId: orphanFlowId,
        connection: {
          convex: { teamId: 42, teamSlug: "acme", sealedAccessToken: "sealed_tok" },
        },
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    const remainingConnections = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    );
    expect(remainingConnections).toEqual([]);
  });

  test("purgeAccount returns structured counts and is idempotent", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    await createSession(t, userId);
    await createSession(t, userId);
    await t.mutation(components.mcp.grants.createApiKey, {
      userId,
      name: "CLI key",
      hash: "hash-cli-1",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:read"],
    });

    const first = await t.mutation(internal.v2.users.purgeAccount, { userId });
    expect(first).toEqual({
      deleted: true,
      revokedSessions: 2,
      revokedGrants: 1,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const second = await t.mutation(internal.v2.users.purgeAccount, { userId });
    expect(second).toEqual({
      deleted: true,
      revokedSessions: 0,
      revokedGrants: 0,
    });
  });
});
