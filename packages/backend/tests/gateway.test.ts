import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

function setupTest() {
  return convexTest(schema, modules);
}

type TestCtx = ReturnType<typeof setupTest>;

function seedReadyApp(
  t: TestCtx,
  userId: Id<"users">,
  slug: string,
  siteUrl = `https://prod-${slug}.convex.site`,
  idNum = 1,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}-${idNum}`,
      name: slug,
      platforms: ["web"],
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", repoName: slug, repositoryId: idNum, installationId: "101" },
        convex: { teamId: 42, projectId: idNum + 100, deploymentName: `prod-${slug}`, siteUrl },
        readyAt: 1_700_000_000_000,
      },
    }),
  );
}

function seedDomain(
  t: TestCtx,
  opts: {
    userId: Id<"users">;
    appId: Id<"apps">;
    hostname: string;
    apexDomain?: string;
    isApex: boolean;
    verified: boolean;
  },
) {
  const now = 1_700_000_000_000;
  return t.run((ctx) =>
    ctx.db.insert("domains", {
      userId: opts.userId,
      appId: opts.appId,
      hostname: opts.hostname,
      apexDomain: opts.apexDomain ?? opts.hostname,
      isApex: opts.isApex,
      deploymentName: "prod-deployment",
      state: opts.verified
        ? { kind: "verified", verifiedAt: now, lastCheckedAt: now }
        : { kind: "unverified", lastCheckedAt: now, nextCheckAt: now + 120_000, checkCount: 0 },
    }),
  );
}

describe("gateway/index:resolve", () => {
  test("preserves *.disposabl.xyz app and preview resolution", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const readyAppId = await seedReadyApp(t, userId, "orbit", "https://prod-orbit.convex.site", 1);

    await t.run(async (ctx) => {
      await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "key-deleting",
        name: "Deleting App",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "deleting",
          slug: "gone-app",
          githubOwner: "acme",
          githubDeleted: false,
          deleteSeq: 1,
          deletingAt: 1_700_000_000_000,
        },
      });
      await ctx.db.insert("previews", {
        appId: readyAppId,
        slug: "feat-login",
        branch: "feat/login",
        hostname: "orbit--feat-login.disposabl.xyz",
        state: {
          kind: "published",
          siteUrl: "https://prev-login.convex.site",
          publishedAt: 1_700_000_000_000,
          archiveAt: 1_701_000_000_000,
        },
      });
      await ctx.db.insert("previews", {
        appId: readyAppId,
        slug: "branch-slug-pr",
        branch: "refs/pull/42/merge",
        hostname: "orbit--branch-slug-pr.disposabl.xyz",
        state: {
          kind: "published",
          siteUrl: "https://prev-pr42.convex.site",
          publishedAt: 1_700_000_000_000,
          archiveAt: 1_701_000_000_000,
        },
      });
      await ctx.db.insert("previews", {
        appId: readyAppId,
        slug: "old-branch",
        branch: "feat/old",
        hostname: "orbit--old-branch.disposabl.xyz",
        state: {
          kind: "archived",
          siteUrl: "https://prev-old.convex.site",
          archivedAt: 1_700_000_000_000,
        },
      });
    });

    expect(await t.query(api.gateway.index.resolve, { hostname: "orbit.disposabl.xyz" })).toEqual({
      origin: "https://prod-orbit.convex.site",
    });
    expect(
      await t.query(api.gateway.index.resolve, { hostname: "  ORBIT.DISPOSABL.XYZ. " }),
    ).toEqual({
      origin: "https://prod-orbit.convex.site",
    });
    expect(
      await t.query(api.gateway.index.resolve, { hostname: "gone-app.disposabl.xyz" }),
    ).toBeNull();
    expect(
      await t.query(api.gateway.index.resolve, { hostname: "orbit--feat-login.disposabl.xyz" }),
    ).toEqual({
      origin: "https://prev-login.convex.site",
    });
    expect(
      await t.query(api.gateway.index.resolve, { hostname: "orbit--pr-42.disposabl.xyz" }),
    ).toEqual({
      origin: "https://prev-pr42.convex.site",
    });
    expect(
      await t.query(api.gateway.index.resolve, { hostname: "orbit--old-branch.disposabl.xyz" }),
    ).toBeNull();
  });

  test("resolves verified custom apex domains and verified custom subdomains", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const apexAppId = await seedReadyApp(
      t,
      userId,
      "apex-app",
      "https://prod-apex.convex.site",
      10,
    );
    const subAppId = await seedReadyApp(t, userId, "sub-app", "https://prod-sub.convex.site", 11);
    const ukAppId = await seedReadyApp(t, userId, "uk-app", "https://prod-uk.convex.site", 12);

    await seedDomain(t, {
      userId,
      appId: apexAppId,
      hostname: "example.com",
      isApex: true,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: subAppId,
      hostname: "app.example.com",
      apexDomain: "example.com",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: ukAppId,
      hostname: "brand.co.uk",
      isApex: true,
      verified: true,
    });

    expect(await t.query(api.gateway.index.resolve, { hostname: "example.com" })).toEqual({
      origin: "https://prod-apex.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "app.example.com" })).toEqual({
      origin: "https://prod-sub.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "brand.co.uk" })).toEqual({
      origin: "https://prod-uk.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.brand.co.uk" })).toEqual({
      origin: "https://prod-uk.convex.site",
    });
  });

  test("resolves www.<apex> only for verified apex domains without conflicting verified www rows", async () => {
    const t = setupTest();
    const [ownerId, otherUserId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", {}),
      await ctx.db.insert("users", {}),
    ]);
    const apexAppId = await seedReadyApp(
      t,
      ownerId,
      "apex-main",
      "https://prod-apex-main.convex.site",
      20,
    );
    const wwwAppId = await seedReadyApp(
      t,
      ownerId,
      "www-app",
      "https://prod-www-app.convex.site",
      21,
    );
    const subAppId = await seedReadyApp(
      t,
      ownerId,
      "sub-only",
      "https://prod-sub-only.convex.site",
      22,
    );
    const unverifiedAppId = await seedReadyApp(
      t,
      ownerId,
      "pending-app",
      "https://prod-pending.convex.site",
      23,
    );
    const foreignAppId = await seedReadyApp(
      t,
      otherUserId,
      "foreign-app",
      "https://prod-foreign.convex.site",
      24,
    );
    const deletingWwwAppId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId: ownerId,
        idempotencyKey: "key-deleting-www",
        name: "Deleting WWW",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "deleting",
          slug: "deleting-www",
          githubOwner: "acme",
          githubDeleted: false,
          deleteSeq: 1,
          deletingAt: 1_700_000_000_000,
        },
      }),
    );

    // Verified apex -> www resolves
    await seedDomain(t, {
      userId: ownerId,
      appId: apexAppId,
      hostname: "launch.com",
      isApex: true,
      verified: true,
    });
    // Verified non-apex subdomain -> www.<sub.domain> must NOT resolve
    await seedDomain(t, {
      userId: ownerId,
      appId: subAppId,
      hostname: "api.launch.com",
      apexDomain: "launch.com",
      isApex: false,
      verified: true,
    });
    // Unverified apex -> www must NOT resolve
    await seedDomain(t, {
      userId: ownerId,
      appId: unverifiedAppId,
      hostname: "pending.com",
      isApex: true,
      verified: false,
    });

    // Explicit verified www row overrides verified apex
    await seedDomain(t, {
      userId: ownerId,
      appId: apexAppId,
      hostname: "split.com",
      isApex: true,
      verified: true,
    });
    await seedDomain(t, {
      userId: ownerId,
      appId: wwwAppId,
      hostname: "www.split.com",
      apexDomain: "split.com",
      isApex: false,
      verified: true,
    });

    // Explicit verified www row pointing to a non-ready app must NOT fall back to apex
    await seedDomain(t, {
      userId: ownerId,
      appId: apexAppId,
      hostname: "stopped.com",
      isApex: true,
      verified: true,
    });
    await seedDomain(t, {
      userId: ownerId,
      appId: deletingWwwAppId,
      hostname: "www.stopped.com",
      apexDomain: "stopped.com",
      isApex: false,
      verified: true,
    });

    // Unverified foreign www row must NOT DoS a verified apex domain's www traffic
    await seedDomain(t, {
      userId: ownerId,
      appId: apexAppId,
      hostname: "shield.com",
      isApex: true,
      verified: true,
    });
    await seedDomain(t, {
      userId: otherUserId,
      appId: foreignAppId,
      hostname: "www.shield.com",
      apexDomain: "shield.com",
      isApex: false,
      verified: false,
    });

    expect(await t.query(api.gateway.index.resolve, { hostname: "www.launch.com" })).toEqual({
      origin: "https://prod-apex-main.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.api.launch.com" })).toBeNull();
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.pending.com" })).toBeNull();
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.split.com" })).toEqual({
      origin: "https://prod-www-app.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.www.split.com" })).toBeNull();
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.stopped.com" })).toBeNull();
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.shield.com" })).toEqual({
      origin: "https://prod-apex-main.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "www.com" })).toBeNull();
  });

  test("rejects unverified domains, duplicate rows, and non-ready or invalid-origin apps", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const readyAppId = await seedReadyApp(t, userId, "ready-ok", "https://prod-ok.convex.site", 30);
    const readyApp2Id = await seedReadyApp(
      t,
      userId,
      "ready-two",
      "https://prod-two.convex.site",
      31,
    );
    const badSiteAppId = await seedReadyApp(t, userId, "bad-site", "https://evil.example.com", 32);

    const [deletingAppId, provisioningAppId, deletedAppId] = await t.run(async (ctx) => {
      const deleting = await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "key-del-custom",
        name: "Deleting",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "deleting",
          slug: "del-custom",
          githubOwner: "acme",
          githubDeleted: false,
          deleteSeq: 1,
          deletingAt: 1_700_000_000_000,
        },
      });
      const provisioning = await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "key-syncing-custom",
        name: "Syncing",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "syncing_secrets",
          slug: "sync-custom",
          github: {
            owner: "acme",
            repoName: "sync-custom",
            repositoryId: 33,
            installationId: "101",
          },
          convex: {
            teamId: 42,
            projectId: 133,
            deploymentName: "prod-sync",
            siteUrl: "https://prod-sync.convex.site",
          },
          retryCount: 0,
          opSeq: 1,
          deadlineAt: 1_700_000_060_000,
        },
      });
      const temp = await ctx.db.insert("apps", {
        userId,
        idempotencyKey: "key-temp-deleted",
        name: "Temp",
        platforms: ["web"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "temp-deleted",
          github: {
            owner: "acme",
            repoName: "temp-deleted",
            repositoryId: 34,
            installationId: "101",
          },
          convex: {
            teamId: 42,
            projectId: 134,
            deploymentName: "prod-temp",
            siteUrl: "https://prod-temp.convex.site",
          },
          readyAt: 1_700_000_000_000,
        },
      });
      await ctx.db.delete("apps", temp);
      return [deleting, provisioning, temp] as const;
    });

    await seedDomain(t, {
      userId,
      appId: readyAppId,
      hostname: "unverified.example.com",
      apexDomain: "example.com",
      isApex: false,
      verified: false,
    });
    await seedDomain(t, {
      userId,
      appId: deletingAppId,
      hostname: "deleting.example.org",
      apexDomain: "example.org",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: provisioningAppId,
      hostname: "syncing.example.org",
      apexDomain: "example.org",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: badSiteAppId,
      hostname: "badsite.example.org",
      apexDomain: "example.org",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: deletedAppId,
      hostname: "orphan.example.org",
      apexDomain: "example.org",
      isApex: false,
      verified: true,
    });

    // Duplicate rows fail closed
    await seedDomain(t, {
      userId,
      appId: readyAppId,
      hostname: "dup.example.net",
      apexDomain: "example.net",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: readyApp2Id,
      hostname: "dup.example.net",
      apexDomain: "example.net",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: readyAppId,
      hostname: "mixed.example.net",
      apexDomain: "example.net",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: readyApp2Id,
      hostname: "mixed.example.net",
      apexDomain: "example.net",
      isApex: false,
      verified: false,
    });

    // Duplicate verified www rows fail closed rather than falling back to apex
    await seedDomain(t, {
      userId,
      appId: readyAppId,
      hostname: "conflict.net",
      isApex: true,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: readyAppId,
      hostname: "www.conflict.net",
      apexDomain: "conflict.net",
      isApex: false,
      verified: true,
    });
    await seedDomain(t, {
      userId,
      appId: readyApp2Id,
      hostname: "www.conflict.net",
      apexDomain: "conflict.net",
      isApex: false,
      verified: true,
    });

    for (const host of [
      "unverified.example.com",
      "unknown.example.com",
      "deleting.example.org",
      "syncing.example.org",
      "badsite.example.org",
      "orphan.example.org",
      "dup.example.net",
      "mixed.example.net",
      "www.conflict.net",
    ]) {
      expect(await t.query(api.gateway.index.resolve, { hostname: host })).toBeNull();
    }
  });

  test("normalizes uppercase and trailing dots and rejects reserved or malformed hostnames", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedReadyApp(t, userId, "norm-app", "https://prod-norm.convex.site", 40);

    await seedDomain(t, { userId, appId, hostname: "custom.io", isApex: true, verified: true });
    await seedDomain(t, {
      userId,
      appId,
      hostname: "mydisposabl.dev",
      isApex: true,
      verified: true,
    });

    // Even if reserved platform hostnames exist in the domains table, gateway must never resolve them
    for (const reserved of [
      "disposabl.xyz",
      "a.b.disposabl.xyz",
      "disposabl.dev",
      "www.disposabl.dev",
      "spoof.convex.site",
      "spoof.convex.cloud",
      "spoof.convex.domains",
      "spoof.vercel.app",
      "spoof.localhost",
      "spoof.local",
      "spoof.internal",
    ]) {
      await seedDomain(t, { userId, appId, hostname: reserved, isApex: false, verified: true });
    }

    expect(await t.query(api.gateway.index.resolve, { hostname: "  CUSTOM.IO.  " })).toEqual({
      origin: "https://prod-norm.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "WWW.CUSTOM.IO.." })).toEqual({
      origin: "https://prod-norm.convex.site",
    });
    expect(await t.query(api.gateway.index.resolve, { hostname: "mydisposabl.dev" })).toEqual({
      origin: "https://prod-norm.convex.site",
    });

    const rejected = [
      "",
      "   ",
      ".",
      "...",
      "localhost",
      "singlelabel",
      "exämple.com",
      "https://custom.io",
      "custom.io:443",
      "custom.io/path",
      "-custom.io",
      "custom-.io",
      "a..custom.io",
      "127.0.0.1",
      "[::1]",
      "foo.123",
      "foo.a",
      `${"a".repeat(64)}.com`,
      `${"a".repeat(50)}.`.repeat(5) + "com",
      "disposabl.xyz",
      "a.b.disposabl.xyz",
      "disposabl.dev",
      "www.disposabl.dev",
      "spoof.convex.site",
      "spoof.convex.cloud",
      "spoof.convex.domains",
      "spoof.vercel.app",
      "spoof.localhost",
      "spoof.local",
      "spoof.internal",
    ];

    for (const host of rejected) {
      expect(await t.query(api.gateway.index.resolve, { hostname: host })).toBeNull();
    }
  });
});
