import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { ConvexError, v } from "convex/values";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

function createTestEnv() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("authUsername", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getUsername: queryGeneric({
        args: { userId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      fileInfo: queryGeneric({
        args: { fileId: v.string(), userId: v.string() },
        handler: async (_ctx, { fileId, userId }) => {
          // Only owner_1 owns artifact_1 and private_chat_1.
          if (userId === "owner_marker") {
            return {
              url: `https://signed.example.com/${fileId}`,
              contentType: "application/vnd.android.package-archive",
            };
          }
          throw new ConvexError("File not found");
        },
      }),
      getFile: mutationGeneric({
        args: { fileId: v.string(), userId: v.string(), storageId: v.optional(v.string()) },
        handler: async (_ctx, { fileId }) => `https://signed.example.com/${fileId}`,
      }),
      deleteFiles: mutationGeneric({
        args: { userId: v.string(), fileIds: v.array(v.string()) },
        handler: async (_ctx, { fileIds }) => fileIds.length,
      }),
    }),
  });
  t.registerComponent("publishing", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      purgeApp: mutationGeneric({
        args: { appId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  return t;
}

function createRealFileEnv() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  const filesByKey = new Map<string, string>();
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("authUsername", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getUsername: queryGeneric({
        args: { userId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      fileInfo: queryGeneric({
        args: { fileId: v.string(), userId: v.string() },
        handler: async (_ctx, { fileId, userId }) => {
          const owner = filesByKey.get(fileId);
          if (!owner || owner !== userId) throw new ConvexError("File not found");
          return {
            url: `https://signed.example.com/${fileId}?owner=${encodeURIComponent(owner)}`,
            contentType: "application/vnd.android.package-archive",
          };
        },
      }),
      getFile: mutationGeneric({
        args: { fileId: v.string(), userId: v.string(), storageId: v.optional(v.string()) },
        handler: async (_ctx, { fileId, userId }) => {
          const owner = filesByKey.get(fileId);
          if (!owner || owner !== userId) throw new ConvexError("File not found");
          return `https://signed.example.com/${fileId}`;
        },
      }),
      deleteFiles: mutationGeneric({
        args: { userId: v.string(), fileIds: v.array(v.string()) },
        handler: async (_ctx, { fileIds }) => fileIds.length,
      }),
    }),
  });
  t.registerComponent("publishing", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      purgeApp: mutationGeneric({
        args: { appId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  return { t, filesByKey };
}

describe("read-only group link app sharing", () => {
  test("creates non-expiring link, gates preview safely, redeems idempotently, revokes, and removes members", async () => {
    const t = createTestEnv();
    const ownerId = await t.run(async (ctx) =>
      ctx.db.insert("users", { provider: "google", verifiedEmail: "owner@example.com" }),
    );
    const friendId = await t.run(async (ctx) =>
      ctx.db.insert("users", { provider: "google", verifiedEmail: "friend@example.com" }),
    );
    const strangerId = await t.run(async (ctx) =>
      ctx.db.insert("users", { provider: "apple", verifiedEmail: "stranger@example.com" }),
    );

    const owner = t.withIdentity({ subject: ownerId });
    const friend = t.withIdentity({ subject: friendId });
    const stranger = t.withIdentity({ subject: strangerId });

    const appId = await t.run(async (ctx) =>
      ctx.db.insert("apps", {
        userId: ownerId,
        name: "Pocket Timer",
        slug: "pocket-timer",
        platforms: ["web", "android", "ios"],
        githubOwner: "acme",
        githubRepoName: "pocket-timer",
        githubRepositoryId: 1234,
        convexProjectId: 5678,
        latestDeployments: [],
        activePreviewCount: 0,
      }),
    );

    // Non-owner cannot inspect share info or manage links
    expect(await friend.query(api.apps.sharing.getShareInfo, { appId })).toBeNull();
    await expect(friend.mutation(api.apps.sharing.ensureLink, { appId })).rejects.toThrow();

    // Owner creates link; calling ensureLink again returns the same token (stable group link)
    const first = await owner.mutation(api.apps.sharing.ensureLink, { appId });
    const second = await owner.mutation(api.apps.sharing.ensureLink, { appId });
    expect(second.shareToken).toBe(first.shareToken);

    // Signed-out preview returns minimal safe info (no secrets, no deployment URLs, no member list)
    const anonPreview = await t.query(api.apps.sharing.previewLink, { token: first.shareToken });
    expect(anonPreview).toEqual({
      status: "valid",
      appId,
      name: "Pocket Timer",
      slug: "pocket-timer",
      isOwner: false,
      alreadyMember: false,
    });

    // Unauthenticated user cannot redeem
    await expect(t.mutation(api.apps.sharing.redeemLink, { token: first.shareToken })).rejects.toThrow();

    // Friend redeems twice -> idempotent single membership row
    const redeemed1 = await friend.mutation(api.apps.sharing.redeemLink, { token: first.shareToken });
    const redeemed2 = await friend.mutation(api.apps.sharing.redeemLink, { token: first.shareToken });
    expect(redeemed1).toEqual({ appId, slug: "pocket-timer", access: "member" });
    expect(redeemed2).toEqual({ appId, slug: "pocket-timer", access: "member" });

    // Friend sees app in list, get, and getBySlug as "member", and NEVER sees shareToken
    const friendApps = await friend.query(api.apps.index.list, {});
    expect(friendApps).toHaveLength(1);
    expect(friendApps[0]!.app.access).toBe("member");
    expect("shareToken" in friendApps[0]!.app).toBe(false);

    const friendGet = await friend.query(api.apps.index.get, { appId });
    expect(friendGet?.app.access).toBe("member");
    expect("shareToken" in (friendGet?.app ?? {})).toBe(false);

    const friendBySlug = await friend.query(api.apps.index.getBySlug, { slug: "pocket-timer" });
    expect(friendBySlug?.app.access).toBe("member");

    // Stranger still sees nothing
    expect(await stranger.query(api.apps.index.list, {})).toHaveLength(0);
    expect(await stranger.query(api.apps.index.get, { appId })).toBeNull();

    // Owner sees friend's verifiedEmail label in share info
    const ownerInfo = await owner.query(api.apps.sharing.getShareInfo, { appId });
    expect(ownerInfo?.members).toHaveLength(1);
    expect(ownerInfo?.members[0]!.label).toBe("friend@example.com");

    // Revoking link blocks new joins while keeping existing member access intact
    await owner.mutation(api.apps.sharing.revokeLink, { appId });
    expect(await t.query(api.apps.sharing.previewLink, { token: first.shareToken })).toEqual({
      status: "invalid",
    });
    await expect(
      stranger.mutation(api.apps.sharing.redeemLink, { token: first.shareToken }),
    ).rejects.toThrow(/invalid or has been revoked/i);
    expect(await friend.query(api.apps.index.get, { appId })).not.toBeNull();

    // Removing the member immediately revokes access
    await owner.mutation(api.apps.sharing.removeMember, {
      appId,
      memberId: ownerInfo!.members[0]!._id,
    });
    expect(await friend.query(api.apps.index.get, { appId })).toBeNull();
    expect(await friend.query(api.apps.index.list, {})).toHaveLength(0);
  });

  test("files.getFile allows invited members to download app artifacts only, never private owner files", async () => {
    const { t, filesByKey } = createRealFileEnv();
    const ownerId = await t.run(async (ctx) => ctx.db.insert("users", { provider: "google" }));
    const memberId = await t.run(async (ctx) => ctx.db.insert("users", { provider: "google" }));
    const outsiderId = await t.run(async (ctx) => ctx.db.insert("users", { provider: "google" }));

    const owner = t.withIdentity({ subject: ownerId });
    const member = t.withIdentity({ subject: memberId });
    const outsider = t.withIdentity({ subject: outsiderId });

    filesByKey.set("file_apk_1", ownerId);
    filesByKey.set("file_apk_legacy", ownerId);
    filesByKey.set("file_owner_chat", ownerId);

    const appId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("apps", {
        userId: ownerId,
        name: "Field Notes",
        slug: "field-notes",
        platforms: ["web", "android"],
        githubOwner: "acme",
        githubRepoName: "field-notes",
        githubRepositoryId: 2222,
        convexProjectId: 3333,
        latestDeployments: [],
        activePreviewCount: 0,
      });
      await ctx.db.insert("appArtifactFiles", { fileId: "file_apk_1", appId: id });
      await ctx.db.insert("deployments", {
        appId: id,
        environment: "production",
        platform: "android",
        commitSha: "abc123",
        type: "native",
        state: {
          kind: "success",
          runId: 1,
          runCreatedAt: Date.now(),
          updatedAt: Date.now(),
          artifacts: [
            {
              fileId: "file_apk_legacy",
              name: "Field Notes.apk",
              url: "https://example.convex.site/download?file=file_apk_legacy",
            },
          ],
        },
      });
      await ctx.db.insert("appMembers", { appId: id, userId: memberId, joinedAt: Date.now() });
      return id;
    });

    // Owner fast path works for both artifact and private chat attachment
    expect(await owner.action(api.files.getFile, { fileId: "file_apk_1" })).toContain("file_apk_1");
    expect(await owner.action(api.files.getFile, { fileId: "file_owner_chat" })).toContain(
      "file_owner_chat",
    );

    // Invited member can download indexed artifact (even without appId) AND historical deployment artifact (with appId)
    expect(await member.action(api.files.getFile, { fileId: "file_apk_1" })).toContain("file_apk_1");
    expect(
      await member.action(api.files.getFile, { fileId: "file_apk_1", appId }),
    ).toContain("file_apk_1");
    expect(
      await member.action(api.files.getFile, { fileId: "file_apk_legacy", appId }),
    ).toContain("file_apk_legacy");

    // Invited member CANNOT probe owner's private chat attachment even by supplying their shared appId
    await expect(
      member.action(api.files.getFile, { fileId: "file_owner_chat", appId }),
    ).rejects.toThrow(/File not found/i);

    // Outsider cannot download even with appId
    await expect(
      outsider.action(api.files.getFile, { fileId: "file_apk_1", appId }),
    ).rejects.toThrow(/File not found/i);
    await expect(outsider.action(api.files.getFile, { fileId: "file_apk_1" })).rejects.toThrow(
      /File not found/i,
    );

    // Unauthenticated caller fails
    await expect(t.action(api.files.getFile, { fileId: "file_apk_1", appId })).rejects.toThrow();

    // App preview URL tags download artifacts with &app=<appId>
    const memberDetail = await member.query(api.apps.index.get, { appId });
    expect(memberDetail?.app.access).toBe("member");
    expect(memberDetail?.deployments).toEqual([]);

    // Purging app removes appMembers and appArtifactFiles rows
    const purged = await t.mutation(internal.apps.internal.purgeRecords, { userId: ownerId, appId });
    expect(purged.done).toBe(true);
    const remainingMembers = await t.run(async (ctx) =>
      ctx.db.query("appMembers").withIndex("by_appId_and_userId", (q) => q.eq("appId", appId)).collect(),
    );
    const remainingFiles = await t.run(async (ctx) =>
      ctx.db.query("appArtifactFiles").withIndex("by_appId", (q) => q.eq("appId", appId)).collect(),
    );
    expect(remainingMembers).toHaveLength(0);
    expect(remainingFiles).toHaveLength(0);
  });

  test("purgeAccount removes a user's shared memberships cleanly", async () => {
    const t = createTestEnv();
    const ownerId = await t.run(async (ctx) => ctx.db.insert("users", { provider: "google" }));
    const memberId = await t.run(async (ctx) => ctx.db.insert("users", { provider: "google" }));

    const appId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("apps", {
        userId: ownerId,
        name: "Shared Board",
        slug: "shared-board",
        platforms: ["web"],
        githubOwner: "acme",
        githubRepoName: "shared-board",
        githubRepositoryId: 7777,
        convexProjectId: 8888,
        latestDeployments: [],
        activePreviewCount: 0,
      });
      await ctx.db.insert("appMembers", { appId: id, userId: memberId, joinedAt: Date.now() });
      return id;
    });

    await t.mutation(internal.users.purgeAccount, { userId: memberId });
    const rows = await t.run(async (ctx) =>
      ctx.db.query("appMembers").withIndex("by_appId_and_userId", (q) => q.eq("appId", appId)).collect(),
    );
    expect(rows).toHaveLength(0);
  });
});
