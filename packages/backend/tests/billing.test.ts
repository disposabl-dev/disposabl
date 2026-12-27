import { generateKeyPairSync } from "node:crypto";
import { register as registerAiBudget } from "@convex-dev/ai-budget/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import workpoolTest from "@convex-dev/workpool/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { api, internal } from "../convex/_generated/api";
import { budget } from "../convex/billing";
import { runBudgetedAiTool } from "../convex/lib/aiTool";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const SITE_URL = "https://some.convex.site";
const ENC_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerAiBudget(t, "aiBudget");
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("staticHosting", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
  });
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

function mockBillingFetch(state: { credits: number }, extra?: (url: string) => Response | null) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const custom = extra?.(url);
    if (custom) return custom;
    const raw =
      init?.body !== undefined
        ? String(init.body)
        : input instanceof Request
          ? await input.clone().text()
          : "";
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const balance = {
      feature_id: "disposabl_credits",
      granted: state.credits,
      remaining: state.credits,
      usage: 0,
      unlimited: false,
      overage_allowed: false,
      max_purchase: null,
      next_reset_at: null,
      breakdown: [],
    };
    if (url.endsWith("/balances.check")) {
      const req = Number(body.required_balance ?? 1);
      return Response.json({
        allowed: state.credits >= req,
        customer_id: String(body.customer_id ?? "u"),
        entity_id: null,
        required_balance: req,
        balance,
        flag: null,
      });
    }
    if (url.endsWith("/customers.get_or_create")) {
      return Response.json({
        id: String(body.customer_id ?? "u"),
        created_at: Date.now(),
        env: "sandbox",
        name: null,
        email: null,
        fingerprint: null,
        metadata: {},
        send_email_receipts: false,
        billing_controls: {},
        licenses: [],
        subscriptions: [],
        purchases: [],
        balances: { disposabl_credits: balance },
        flags: {},
      });
    }
    return new Response(`Unhandled ${url}`, { status: 500 });
  }) as typeof fetch;
}

describe("billing and provisioning gates", () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONNECTIONS_ENCRYPTION_KEY",
    "AUTUMN_SECRET_KEY",
    "STORE_WEBHOOK_SECRET",
    "APP_STORE_ISSUER_ID",
    "APP_STORE_KEY_ID",
    "APP_STORE_PRIVATE_KEY",
    "DISPOSABL_SANDBOX_PROVIDER",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = ENC_KEY;
    process.env.AUTUMN_SECRET_KEY = "am_sk_test_billing_local";
    delete process.env.DISPOSABL_SANDBOX_PROVIDER;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("zero-credit balance blocks credit checks and canvas heartbeat", async () => {
    vi.useFakeTimers();
    const state = { credits: 0 };
    globalThis.fetch = mockBillingFetch(state);
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));

    expect(await t.action(internal.payments.checkCredits, { userId, required: 1 })).toEqual({
      enabled: true,
      allowed: false,
      balance: 0,
      plan: null,
    });
    await expect(t.action(internal.canvas.heartbeat, { userId, ttlSeconds: 600 })).rejects.toThrow(
      "Out of credits. Add credits to continue.",
    );

    state.credits = 500;
    expect(await t.action(internal.payments.checkCredits, { userId, required: 1 })).toEqual({
      enabled: true,
      allowed: true,
      balance: 500,
      plan: null,
    });

    // retryDeduct reschedules below MAX_RETRY_DEDUCT_ATTEMPTS and stops at the cap
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: "bad_request", message: "boom" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const before = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()))
      .length;
    await t.action(internal.billing.retryDeduct, {
      userId,
      credits: 1,
      key: "retry-0",
      kind: "ai",
      attempt: 0,
    });
    const afterFirst = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect()))
      .length;
    expect(afterFirst).toBe(before + 1);
    await t.action(internal.billing.retryDeduct, {
      userId,
      credits: 1,
      key: "retry-cap",
      kind: "ai",
      attempt: 11,
    });
    expect(
      (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).length,
    ).toBe(afterFirst);
  });

  test("settled usage advances usageVersion even when requests settle out of order", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    expect(await t.query(api.billing.usageVersion, {})).toBeNull();
    expect(await authed.query(api.billing.usageVersion, {})).toBeNull();

    const older = await t.run((ctx) =>
      budget.begin(ctx, {
        userId,
        model: "model/primary",
        action: "agent.turn",
        estimatedCostNanos: 5_000_000,
        idempotencyKey: "uv-1",
      }),
    );
    const newer = await t.run((ctx) =>
      budget.begin(ctx, {
        userId,
        model: "compute/session",
        action: "sandbox.compute",
        estimatedCostNanos: 10_000_000,
        idempotencyKey: "uv-2",
      }),
    );
    expect(older.allowed && newer.allowed).toBe(true);
    expect(await authed.query(api.billing.usageVersion, {})).toBeNull();

    if (older.allowed && newer.allowed) {
      await t.run((ctx) =>
        budget.settle(ctx, { requestId: newer.requestId, costNanos: 10_000_000 }),
      );
      const v1 = await authed.query(api.billing.usageVersion, {});
      expect(v1).toBe(`${newer.requestId}:10000000`);
      await t.run((ctx) =>
        budget.settle(ctx, { requestId: older.requestId, costNanos: 5_000_000 }),
      );
      const v2 = await authed.query(api.billing.usageVersion, {});
      expect(v2).toBe(`${newer.requestId}:10000000,${older.requestId}:5000000`);
      expect(v2).not.toBe(v1);
    }
  });

  test("unbound or foreign store receipts and unsigned webhooks are rejected", async () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    process.env.STORE_WEBHOOK_SECRET = "webhook_secret_42";
    process.env.APP_STORE_ISSUER_ID = "issuer-uuid";
    process.env.APP_STORE_KEY_ID = "KEY1234567";
    process.env.APP_STORE_PRIVATE_KEY = privateKey
      .export({ format: "pem", type: "pkcs8" })
      .toString();

    const makeJws = (payload: Record<string, unknown>) =>
      `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

    const t = setupTest();
    const [userId, otherUserId] = await t.run(async (ctx) => [
      await ctx.db.insert("users", {}),
      await ctx.db.insert("users", {}),
    ]);
    const otherToken = await t.mutation(internal.payments.storeAccount, { userId: otherUserId });
    const authed = t.withIdentity({ subject: userId });
    let receiptAccount = "00000000-0000-0000-0000-000000000000";

    globalThis.fetch = mockBillingFetch({ credits: 0 }, (url) => {
      if (url === "https://api.storekit-sandbox.apple.com/inApps/v1/transactions/500001") {
        return Response.json({
          signedTransactionInfo: makeJws({
            productId: "disposabl_factory",
            transactionId: "500001",
            originalTransactionId: "500001",
            bundleId: "dev.disposabl.mobile",
            environment: "Sandbox",
            quantity: 1,
            appAccountToken: receiptAccount,
            type: "Auto-Renewable Subscription",
            expiresDate: Date.now() + 86_400_000,
          }),
        });
      }
      return null;
    });

    await expect(
      authed.action(api.payments.sync, {
        receipt: { store: "apple", token: "500001", subscription: true },
      }),
    ).rejects.toThrow("Purchase belongs to another account.");
    receiptAccount = otherToken;
    await expect(
      authed.action(api.payments.sync, {
        receipt: { store: "apple", token: "500001", subscription: true },
      }),
    ).rejects.toThrow("Purchase belongs to another account.");
    expect((await t.fetch("/payments/store", { method: "POST", body: "{}" })).status).toBe(401);
    expect(
      (await t.fetch("/payments/store?token=wrong", { method: "POST", body: "{}" })).status,
    ).toBe(401);
  });

  test("missing required connections gate app creation", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    await expect(
      authed.mutation(api.apps.index.startCreate, { name: "Orbit App" }),
    ).rejects.toThrow(/connections\/startFlow.*github/i);
    await t.run((ctx) =>
      ctx.db.insert("connections", {
        userId,
        github: { owner: "acme", installationId: "101", member: { id: 7, login: "alice" } },
      }),
    );
    await expect(
      authed.mutation(api.apps.index.startCreate, { name: "Orbit App" }),
    ).rejects.toThrow(/connections\/startFlow.*convex/i);
  });

  test("runBudgetedAiTool settles once, redacts secrets, handles abort/timeout, and does not double-settle", async () => {
    const base = {
      ctx: {} as never,
      userId: "u1",
      threadId: "t1",
      runId: "r1",
      apiKey: "sk-live-secret-999",
      isHalted: async () => false,
      model: "test-model",
      action: "test_tool",
      provider: "test",
      purpose: "test",
      keyPrefix: "tool",
      executionId: "ex1",
      prompt: "hello",
      estimatedCostNanos: 1_000,
      timeoutMs: 1_000,
      timeoutLabel: "Tool",
    };

    const settled: Array<Record<string, unknown>> = [];
    const makeReserve = (failSettle = false) =>
      (async () => async (usage: Record<string, unknown>) => {
        settled.push(usage);
        if (failSettle) throw new Error("settle failed");
      }) as never;

    const ok = await runBudgetedAiTool(
      { ...base, signal: new AbortController().signal, reserveImpl: makeReserve() },
      async () => ({ value: "done", settle: { costNanos: 42 } }),
    );
    expect(ok).toBe("done");
    expect(settled).toEqual([{ costNanos: 42 }]);

    settled.length = 0;
    await expect(
      runBudgetedAiTool(
        { ...base, signal: new AbortController().signal, reserveImpl: makeReserve() },
        async () => {
          throw new Error("boom with sk-live-secret-999");
        },
      ),
    ).rejects.toThrow(/\[REDACTED\]/);
    expect(settled).toHaveLength(1);
    expect(String(settled[0]?.error)).not.toContain("sk-live-secret-999");

    settled.length = 0;
    const ac = new AbortController();
    ac.abort();
    await expect(
      runBudgetedAiTool({ ...base, signal: ac.signal, reserveImpl: makeReserve() }, async () => {
        throw new Error("aborted");
      }),
    ).rejects.toThrow(/stopped/i);
    expect(settled).toHaveLength(1);

    settled.length = 0;
    await expect(
      runBudgetedAiTool(
        {
          ...base,
          timeoutMs: 15,
          signal: new AbortController().signal,
          reserveImpl: makeReserve(),
        },
        async ({ requestSignal }) =>
          await new Promise((_, reject) => {
            requestSignal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    ).rejects.toThrow(/timed out/i);
    expect(settled).toHaveLength(1);

    settled.length = 0;
    await expect(
      runBudgetedAiTool(
        { ...base, signal: new AbortController().signal, reserveImpl: makeReserve(true) },
        async () => ({ value: "ok", settle: { costNanos: 10 } }),
      ),
    ).rejects.toThrow("settle failed");
    expect(settled).toEqual([{ costNanos: 10 }]);
  });
});
