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
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { register as registerWorkflow } from "@convex-dev/workflow/test";
import filesSchema from "@disposabl/kit/server/files/schema.js";
import { convexTest } from "convex-test";
import { actionGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import schema from "../convex/schema";
import agentV2Schema from "../convex/v2/components/agent/schema";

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
const agentV2Modules = {
  ...import.meta.glob("../convex/v2/components/agent/**/*.{ts,js}"),
  "../convex/v2/components/agent/testStorage.ts": async () => ({
    storeBlob: actionGeneric({
      args: { bytes: v.bytes() },
      returns: v.id("_storage"),
      handler: async (ctx, { bytes }) =>
        await ctx.storage.store(new Blob([bytes], { type: "application/octet-stream" })),
    }),
    hasBlob: queryGeneric({
      args: { storageId: v.id("_storage") },
      returns: v.boolean(),
      handler: async (ctx, { storageId }) => (await ctx.db.system.get("_storage", storageId)) !== null,
    }),
  }),
};

function setupTest() {
  const t = convexTest(schema, modules);
  registerCore(t);
  registerEmail(t);
  registerResendStub(t);
  registerGoogleOauth(t);
  registerAppleOauth(t);
  registerUsername(t);
  registerMcp(t);
  rateLimiterTest.register(t);
  registerStateMachines(t);
  t.registerComponent("files", filesSchema, filesModules);
  t.registerComponent("publishing", publishingSchema, publishingModules);
  const agentV2Api = t.registerComponent<any>("agentV2", agentV2Schema, agentV2Modules);
  registerAgent(t, "agentV2/agent");
  registerWorkflow(t, "agentV2/workflow");
  registerStateMachines(t, "agentV2/stateMachines");
  return { t, agentV2Api };
}

const DEFAULT_TTL = {
  accessTokenTtlSeconds: 1800,
  refreshInactivityTimeoutSeconds: 60 * 60 * 24 * 30,
  sessionMaxLifetimeSeconds: 60 * 60 * 24 * 90,
};

async function createSession(
  t: ReturnType<typeof setupTest>["t"],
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
  t: ReturnType<typeof setupTest>["t"],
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
  if (!match) throw new Error(`Could not extract emailCode from sent email: ${body}`);
  const completed = await t.mutation(components.authEmail.challenge.signUp.complete, {
    browserSecret: started.browserSecret,
    emailCode: decodeURIComponent(match[1]),
  });
  if (!completed.success) {
    throw new Error(`Failed to complete email verification: ${JSON.stringify(completed.userError)}`);
  }
}

describe("v2/users & agentV2 GDPR erasure", () => {
  const savedCloudUrl = process.env.CONVEX_CLOUD_URL;
  const savedBoatKey = process.env.BOAT_API_KEY;
  const savedCubicleKey = process.env.CUBICLE_API_KEY;

  beforeEach(() => {
    process.env.CONVEX_CLOUD_URL = "https://example.convex.cloud";
    process.env.BOAT_API_KEY = "";
    process.env.CUBICLE_API_KEY = "";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedCloudUrl === undefined) delete process.env.CONVEX_CLOUD_URL;
    else process.env.CONVEX_CLOUD_URL = savedCloudUrl;
    if (savedBoatKey === undefined) delete process.env.BOAT_API_KEY;
    else process.env.BOAT_API_KEY = savedBoatKey;
    if (savedCubicleKey === undefined) delete process.env.CUBICLE_API_KEY;
    else process.env.CUBICLE_API_KEY = savedCubicleKey;
  });

  test("me returns null when unauthenticated or deleted, and resolves email/username/OAuth profiles", async () => {
    const { t } = setupTest();
    expect(await t.query(api.v2.users.me, {})).toBeNull();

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
    expect(await t.query(internal.v2.users.profile, { userId: usernameUserId })).toEqual({
      userId: usernameUserId,
      username: "legacy_bob",
      label: "legacy_bob",
    });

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
  });

  test("deleteAccount purges sessions, identities, files, agentV2 state/blobs, grants, and owned apps without affecting other users", async () => {
    const { t, agentV2Api } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherUserId = await t.run((ctx) => ctx.db.insert("users", {}));

    await verifyEmailForUser(t, userId, "victim@example.com");
    const session = await createSession(t, userId);
    const otherSession = await createSession(t, otherUserId);
    const authed = t.withIdentity(sessionIdentity(session));
    const otherAuthed = t.withIdentity(sessionIdentity(otherSession));

    // Seed MCP grant, files, app + icon blob, connection, storeAccount, rateLimit
    await t.mutation(components.mcp.grants.createApiKey, {
      userId,
      name: "CLI key",
      hash: "hash-victim-1",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:read"],
    });
    await t.mutation(components.mcp.grants.createApiKey, {
      userId: otherUserId,
      name: "Other key",
      hash: "hash-other-1",
      resource: "https://example.convex.site/mcp",
      scopes: ["apps:read"],
    });

    const iconBlobId = await t.run((ctx) =>
      ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })),
    );
    const { victimV2AppId, otherV2AppId } = await t.run(async (ctx) => {
      const victimAppId = await ctx.db.insert("apps", {
        userId,
        name: "My App",
        slug: "my-app",
        iconStorageId: iconBlobId,
        platforms: ["web"],
        githubOwner: "acme",
        githubRepoName: "my-app",
        githubRepositoryId: 101,
        convexProjectId: 202,
      });
      await ctx.db.insert("apps", {
        userId: otherUserId,
        name: "Other App",
        slug: "other-app",
        platforms: ["web"],
        githubOwner: "acme",
        githubRepoName: "other-app",
        githubRepositoryId: 102,
        convexProjectId: 203,
      });
      const vApp = await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "k-victim",
        name: "Victim V2",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "victim-v2",
          github: { owner: "acme", repoName: "victim-v2", repositoryId: 111, installationId: "1" },
          convex: { teamId: 1, projectId: 211, deploymentName: "prod-v2", siteUrl: "https://prod-v2.convex.site" },
          readyAt: Date.now(),
        },
      });
      await ctx.db.insert("v2AppMembers", {
        appId: vApp,
        email: "guest@example.com",
        role: "read",
        invitedBy: userId,
        invitedAt: Date.now(),
      });
      const oApp = await ctx.db.insert("v2Apps", {
        userId: otherUserId,
        idempotencyKey: "k-other",
        name: "Other V2",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "other-v2",
          github: { owner: "acme", repoName: "other-v2", repositoryId: 112, installationId: "2" },
          convex: { teamId: 2, projectId: 212, deploymentName: "prod-o2", siteUrl: "https://prod-o2.convex.site" },
          readyAt: Date.now(),
        },
      });
      await ctx.db.insert("v2AppMembers", {
        appId: oApp,
        email: "victim@example.com",
        role: "read",
        invitedBy: otherUserId,
        invitedAt: Date.now(),
      });
      await ctx.db.insert("v2AppMembers", {
        appId: oApp,
        email: "keep@example.com",
        role: "write",
        invitedBy: otherUserId,
        invitedAt: Date.now(),
      });
      await ctx.db.insert("v2Connections", { userId });
      await ctx.db.patch("users", userId, { storeToken: "tok-1" });
      await ctx.db.insert("v2Domains", {
        userId,
        appId: victimAppId,
        hostname: "victim.example.com",
        apexDomain: "victim.example.com",
        isApex: true,
        deploymentName: "victim-dep-123",
        state: {
          kind: "verified",
          verifiedAt: Date.now(),
          lastCheckedAt: Date.now(),
        },
      });
      return { victimV2AppId: vApp, otherV2AppId: oApp };
    });
    await t.mutation(internal.v2.domains.internal.consumeSearchQuota, { userId });

    // Seed an agentV2 thread with checkpoint + journal blobs for userId and another thread for otherUserId
    const sent = await authed.mutation(api.v2.agent.index.sendMessage, { message: "hello v2" });
    const otherSent = await otherAuthed.mutation(api.v2.agent.index.sendMessage, {
      message: "keep me",
    });
    const cpStorageId = await t.action(agentV2Api.testStorage.storeBlob, {
      bytes: new Uint8Array([9, 8, 7]).buffer,
    });
    const journalStorageId = await t.action(agentV2Api.testStorage.storeBlob, {
      bytes: new Uint8Array([4, 5, 6]).buffer,
    });
    await t.mutation(components.agentV2.persistence.append, {
      threadId: sent.threadId,
      expected: null,
      idempotencyKey: "k1",
      data: new Uint8Array([1, 2]).buffer,
    });
    await t.mutation(components.agentV2.persistence.saveCheckpoint, {
      threadId: sent.threadId,
      through: "1",
      storageId: cpStorageId,
    });
    await t.mutation(components.agentV2.persistence.append, {
      threadId: sent.threadId,
      expected: "1",
      idempotencyKey: "k2",
      storageId: journalStorageId,
    });
    const loadedBefore = await t.query(components.agentV2.persistence.load, { threadId: sent.threadId });
    expect(loadedBefore.checkpointThrough).toBe("1");
    expect(loadedBefore.records).toHaveLength(1);
    expect(await t.query(agentV2Api.testStorage.hasBlob, { storageId: cpStorageId })).toBe(true);
    expect(await t.query(agentV2Api.testStorage.hasBlob, { storageId: journalStorageId })).toBe(true);

    // Delete victim account
    await authed.mutation(api.v2.users.deleteAccount, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // Verify victim records are completely gone
    expect(await t.query(components.auth.public.listSessions, { userId })).toEqual([]);
    expect(await t.query(components.mcp.grants.list, { userId })).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get("users", userId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", iconBlobId))).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ),
    ).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ),
    ).toEqual([]);
    expect(await t.query(internal.payments.owner, { token: "tok-1" })).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("v2Domains")
          .withIndex("by_userId", (q) => q.eq("userId", userId))
          .collect(),
      ),
    ).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get("v2Apps", victimV2AppId))).toBeNull();
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("v2AppMembers")
          .withIndex("by_appId_and_email", (q) => q.eq("appId", victimV2AppId))
          .collect(),
      ),
    ).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("v2AppMembers")
          .withIndex("by_email", (q) => q.eq("email", "victim@example.com"))
          .collect(),
      ),
    ).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("v2AppMembers")
          .withIndex("by_appId_and_email", (q) => q.eq("appId", otherV2AppId))
          .collect(),
      ),
    ).toHaveLength(1);

    // Verify agentV2 thread status, persistence records, and component storage blobs were purged
    expect(await t.query(components.agentV2.messages.getStatus, { userId })).toEqual({
      threadId: null,
      status: "idle",
      isActive: false,
      activeOrder: null,
    });
    expect(
      await t.query(components.agentV2.persistence.load, { threadId: sent.threadId }),
    ).toEqual({ checkpointThrough: null, checkpointUrl: null, records: [] });
    expect(await t.query(agentV2Api.testStorage.hasBlob, { storageId: cpStorageId })).toBe(false);
    expect(await t.query(agentV2Api.testStorage.hasBlob, { storageId: journalStorageId })).toBe(false);

    // Verify other user's data and agentV2 thread are completely untouched
    expect(await t.query(components.auth.public.listSessions, { userId: otherUserId })).toHaveLength(1);
    expect(await t.query(components.mcp.grants.list, { userId: otherUserId })).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.get("users", otherUserId))).not.toBeNull();
    expect(
      (await otherAuthed.query(api.v2.agent.index.getStatus, { threadId: otherSent.threadId })).threadId,
    ).toBe(otherSent.threadId);
  });

  test("in-flight OAuth connectionFlows cannot recreate credentials after deleteAccount", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const session = await createSession(t, userId);
    const authed = t.withIdentity(sessionIdentity(session));

    const claimedFlowId = await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "convex",
      stateHash: "claimed-hash-1",
    });
    await t.mutation(internal.v2.connections.internal.claimFlow, {
      provider: "convex",
      stateHash: "claimed-hash-1",
    });
    await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "github",
      stateHash: "pending-hash-2",
    });

    await authed.mutation(api.v2.users.deleteAccount, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await expect(
      t.mutation(internal.v2.connections.internal.claimFlow, {
        provider: "github",
        stateHash: "pending-hash-2",
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    await expect(
      t.mutation(internal.v2.connections.internal.saveFlow, {
        flowId: claimedFlowId,
        connection: {
          convex: { teamId: 42, teamSlug: "acme", accessToken: "sealed_tok" },
        },
      }),
    ).rejects.toThrow("Invalid or expired connection link");
  });

  test("purgeAccount is idempotent and returns structured counts", async () => {
    const { t } = setupTest();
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
    expect(first).toEqual({ deleted: true, revokedSessions: 2, revokedGrants: 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const second = await t.mutation(internal.v2.users.purgeAccount, { userId });
    expect(second).toEqual({ deleted: true, revokedSessions: 0, revokedGrants: 0 });
  });
});
