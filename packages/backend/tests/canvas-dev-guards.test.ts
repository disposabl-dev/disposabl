import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

function setupTest() {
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
  return t;
}

describe("dev Canvas guards and payments:current fallback", () => {
  const saved: Record<string, string | undefined> = {};
  const keys = [
    "DISPOSABL_ENV",
    "DISPOSABL_SITE_URL",
    "CONVEX_SITE_URL",
    "AUTUMN_SECRET_KEY",
  ] as const;

  beforeEach(() => {
    for (const k of keys) saved[k] = process.env[k];
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test("devPreviewEnabled fails closed on production and unset remote deployments", async () => {
    const t = setupTest();

    process.env.CONVEX_SITE_URL = "https://dev-example.convex.site";
    delete process.env.DISPOSABL_ENV;
    delete process.env.DISPOSABL_SITE_URL;
    expect(await t.query(api.canvas.devPreviewEnabled, {})).toBe(false);

    process.env.DISPOSABL_ENV = "development";
    process.env.DISPOSABL_SITE_URL = "https://www.disposabl.dev";
    expect(await t.query(api.canvas.devPreviewEnabled, {})).toBe(false);

    process.env.DISPOSABL_ENV = "production";
    delete process.env.DISPOSABL_SITE_URL;
    expect(await t.query(api.canvas.devPreviewEnabled, {})).toBe(false);

    process.env.DISPOSABL_ENV = "development";
    expect(await t.query(api.canvas.devPreviewEnabled, {})).toBe(true);

    delete process.env.DISPOSABL_ENV;
    process.env.CONVEX_SITE_URL = "http://127.0.0.1:3211";
    expect(await t.query(api.canvas.devPreviewEnabled, {})).toBe(true);
  });

  test("payments:current degrades cleanly without AUTUMN_SECRET_KEY in dev but stays strict in prod", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: `${userId}|${userId}` });

    delete process.env.AUTUMN_SECRET_KEY;
    delete process.env.DISPOSABL_SITE_URL;
    process.env.CONVEX_SITE_URL = "https://dev-example.convex.site";
    process.env.DISPOSABL_ENV = "development";

    // Unauthenticated callers are still rejected in dev.
    await expect(t.action(api.payments.current, {})).rejects.toThrow();

    // Authenticated dev callers get a clean zero-balance sandbox status instead of throwing.
    const devStatus = await authed.action(api.payments.current, {});
    expect(devStatus).toEqual({
      credits: 0,
      plan: null,
      source: null,
      sandbox: true,
      apple: false,
      google: false,
    });

    // Production deployments must still fail loudly when AUTUMN_SECRET_KEY is missing.
    process.env.DISPOSABL_SITE_URL = "https://www.disposabl.dev";
    await expect(authed.action(api.payments.current, {})).rejects.toThrow(
      /AUTUMN_SECRET_KEY/,
    );
  });
});
