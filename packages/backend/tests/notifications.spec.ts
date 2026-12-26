import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockStaticHostingModules = { "./_generated/api.js": async () => ({}) };
const mockMcpModules = { "./_generated/api.js": async () => ({}) };

const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockStaticHostingModules);
  t.registerComponent("mcp", defineSchema({}), mockMcpModules);
  return t;
}

async function seedApp(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  platforms: Array<"web" | "android" | "ios" | "macos">,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: crypto.randomUUID(),
      name: "Pulse App",
      platforms,
      features: [],
      state: {
        kind: "ready",
        slug: "pulse-app",
        github: { owner: "acme", installationId: "123", repoName: "pulse-app", repositoryId: 99 },
        convex: { teamId: 1, projectId: 2, deploymentName: "pulse-prod", siteUrl: "https://pulse-prod.convex.site" },
        readyAt: Date.now(),
      },
    }),
  );
}

describe("notifications enable/disable/status", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      GOOGLE_CLOUD_OAUTH_CLIENT_ID: "gcp-client-id",
      GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: "gcp-client-secret",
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

  test("web-only app enables notifications immediately and can be disabled", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web"]);
    const authed = t.withIdentity({ subject: userId });

    const before = await authed.query(api.notifications.index.status, { appId });
    expect(before?.status).toBe("disabled");
    expect(before?.enabled).toBe(false);

    const enabled = await authed.action(api.notifications.index.enable, { appId });
    expect(enabled.status).toBe("enabled");
    expect(enabled.enabled).toBe(true);
    expect(enabled.errors).toEqual([]);

    const after = await authed.query(api.notifications.index.status, { appId });
    expect(after?.status).toBe("enabled");

    const disabled = await authed.mutation(api.notifications.index.disable, { appId });
    expect(disabled.status).toBe("disabled");
    expect(disabled.enabled).toBe(false);
  });

  test("android-only app without Google Cloud OAuth stays disabled and returns a live OAuth connection flow link", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android"]);
    const authed = t.withIdentity({ subject: userId });

    const res = await authed.action(api.notifications.index.enable, { appId });
    expect(res.status).toBe("disabled");
    expect(res.enabled).toBe(false);
    expect(res.errors).toHaveLength(1);
    const err = res.errors[0]!;
    expect(err.code).toBe("google_cloud_not_connected");
    expect(err.platform).toBe("android");
    expect(err.connectUrl).toBeTruthy();

    const url = new URL(err.connectUrl!);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("gcp-client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/googleCloud`);
    expect(url.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/cloud-platform");
    expect(url.searchParams.get("access_type")).toBe("offline");

    const flow = await t.run((ctx) => ctx.db.query("connectionFlows").unique());
    expect(flow?.provider).toBe("googleCloud");
    expect(flow?.state.kind).toBe("pending");
  });

  test("ios-only app without APNs stays disabled and prompts for secure APNs credentials", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios"]);
    const authed = t.withIdentity({ subject: userId });

    const res = await authed.action(api.notifications.index.enable, { appId });
    expect(res.status).toBe("disabled");
    expect(res.enabled).toBe(false);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.code).toBe("apns_not_connected");
    expect(res.errors[0]!.platform).toBe("ios");
    expect(res.errors[0]!.requiredFields).toEqual(["teamId", "keyId", "privateKey"]);
  });

  test("android + ios app missing both returns both errors simultaneously", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android", "ios"]);
    const authed = t.withIdentity({ subject: userId });

    const res = await authed.action(api.notifications.index.enable, { appId });
    expect(res.status).toBe("disabled");
    expect(res.enabled).toBe(false);
    expect(res.errors.map((e) => e.code)).toEqual([
      "google_cloud_not_connected",
      "apns_not_connected",
    ]);
    expect(res.errors[0]!.connectUrl).toContain("accounts.google.com");
    expect(res.errors[1]!.requiredFields).toEqual(["teamId", "keyId", "privateKey"]);
  });

  test("local manifestPlatforms overrides app record platforms and enables once Google Cloud and APNs are connected", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web"]);
    const authed = t.withIdentity({ subject: userId });

    // Even if app record only had ["web"], disposabl.json with android + ios must require both connections.
    const blocked = await authed.action(api.notifications.index.enable, {
      appId,
      manifestPlatforms: ["web", "android", "ios"],
    });
    expect(blocked.status).toBe("disabled");
    expect(blocked.manifestSource).toBe("local_manifest");
    expect(blocked.errors).toHaveLength(2);

    // Connect both googleCloud and apns on the user account.
    await t.run((ctx) =>
      ctx.db.insert("connections", {
        userId,
        googleCloud: {
          email: "dev@example.com",
          subject: "sub-123",
          accessToken: "sealed-access",
          refreshToken: "sealed-refresh",
          scopes: ["openid", "email", "https://www.googleapis.com/auth/cloud-platform"],
          connectedAt: Date.now(),
        },
        apns: {
          teamId: "TEAM123456",
          production: { keyId: "KEY1234567", privateKey: "sealed-apns" },
        },
      }),
    );

    const enabled = await authed.action(api.notifications.index.enable, {
      appId,
      manifestPlatforms: ["web", "android", "ios"],
    });
    expect(enabled.status).toBe("enabled");
    expect(enabled.enabled).toBe(true);
    expect(enabled.errors).toEqual([]);
    expect(enabled.checks.android).toEqual({ required: true, ready: true, email: "dev@example.com" });
    expect(enabled.checks.ios).toEqual({ required: true, ready: true, teamId: "TEAM123456" });
  });
});
