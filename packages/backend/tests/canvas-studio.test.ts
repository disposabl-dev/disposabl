import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

function setupTest(opts?: { boatSandbox?: { sandboxId: string; state: string } | null }) {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("boat", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./sandboxes.ts": async () => ({
      get: queryGeneric({
        args: { ownerId: v.string(), key: v.string() },
        handler: async () => opts?.boatSandbox ?? null,
      }),
    }),
  });
  return t;
}

async function seedReadyApp(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  slug: string,
  repoId: number,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: slug,
      platforms: ["web", "ios", "android"],
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", repoName: slug, repositoryId: repoId, installationId: "101" },
        convex: {
          teamId: 42,
          projectId: repoId + 100,
          deploymentName: `prod-${slug}`,
          siteUrl: `https://prod-${slug}.convex.site`,
        },
        readyAt: 1000,
      },
    }),
  );
}

describe("custom domain live URL resolution & passive Canvas studio session", () => {
  let prevProvider: string | undefined;
  beforeEach(() => {
    prevProvider = process.env.DISPOSABL_SANDBOX_PROVIDER;
    process.env.DISPOSABL_SANDBOX_PROVIDER = "boat";
  });
  afterEach(() => {
    if (prevProvider === undefined) delete process.env.DISPOSABL_SANDBOX_PROVIDER;
    else process.env.DISPOSABL_SANDBOX_PROVIDER = prevProvider;
  });

  test("presentAppSummary prefers the primary verified custom domain and ignores unverified domains", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedReadyApp(t, userId, "orbit", 901);

    await t.run((ctx) =>
      ctx.db.insert("deployments", {
        appId,
        platform: "web",
        commitSha: "abc1234",
        type: "native",
        state: {
          kind: "success",
          runId: 1,
          url: "https://prod-orbit.convex.site",
          updatedAt: 2000,
        },
      }),
    );

    const beforeDomains = await t.query(internal.apps.internal.getBySlug, {
      userId,
      slug: "orbit",
    });
    expect(beforeDomains?.app.url).toBe("https://orbit.disposabl.xyz");
    expect(beforeDomains?.app.customDomain).toBeUndefined();
    expect(beforeDomains?.deployments.find((d) => d.platform === "web")?.url).toBe(
      "https://orbit.disposabl.xyz",
    );

    // Unverified domain must not override the production URL
    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId,
      appId,
      hostname: "pending.orbit.app",
      apexDomain: "orbit.app",
      isApex: false,
      deploymentName: "prod-orbit",
    });
    const withUnverified = await t.query(internal.apps.internal.getBySlug, {
      userId,
      slug: "orbit",
    });
    expect(withUnverified?.app.url).toBe("https://orbit.disposabl.xyz");
    expect(withUnverified?.app.customDomain).toBeUndefined();

    // Verified custom domain takes precedence across app.url, customDomain, and web deployment URL
    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId,
      appId,
      hostname: "old.orbit.app",
      apexDomain: "orbit.app",
      isApex: false,
      deploymentName: "prod-orbit",
      verifiedAt: 3000,
    });
    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId,
      appId,
      hostname: "orbit.app",
      apexDomain: "orbit.app",
      isApex: true,
      deploymentName: "prod-orbit",
      verifiedAt: 5000,
    });

    const withVerified = await t.query(internal.apps.internal.getBySlug, {
      userId,
      slug: "orbit",
    });
    expect(withVerified?.app.customDomain).toBe("orbit.app");
    expect(withVerified?.app.url).toBe("https://orbit.app");
    expect(withVerified?.deployments.find((d) => d.platform === "web")?.url).toBe(
      "https://orbit.app",
    );
  });

  test("api.canvas.getStudioSession requires authentication and stays passive when sandbox is stopped", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));

    await expect(t.action(api.canvas.getStudioSession, {})).rejects.toThrow();

    const authed = t.withIdentity({ subject: `${userId}|${userId}` });
    const session = await authed.action(api.canvas.getStudioSession, { appSlug: "orbit" });
    expect(session).toEqual({
      running: false,
      boardReady: false,
      boardStarting: false,
      studioUrl: null,
      appId: null,
      state: "stopped",
      provider: "boat",
    });
  });

  test("api.canvas.getStudioSession with passiveOnly skips in-box exec/host when sandbox is running", async () => {
    const t = setupTest({ boatSandbox: { sandboxId: "sb_running", state: "running" } });
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: `${userId}|${userId}` });

    // Boat mock omits exec/host — any in-box command or host call would throw
    const session = await authed.action(api.canvas.getStudioSession, {
      appSlug: "orbit",
      passiveOnly: true,
    });
    expect(session).toEqual({
      running: true,
      boardReady: false,
      boardStarting: false,
      studioUrl: null,
      appId: null,
      state: "running",
      provider: "boat",
    });
  });
});
