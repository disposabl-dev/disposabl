import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { autumnPlanId, billing } from "@disposabl/kit/server/payments/autumn";
import { storeReady } from "@disposabl/kit/server/payments/config";
import { applePurchase, googlePurchase, notification, verify } from "@disposabl/kit/server/payments/stores";
import { androidApplicationId, iosBundleId, paymentsEnabled } from "../convex/features";
import {
  billingConfig,
  catalog,
  creditsFromUsage,
  isSubscription,
  plans,
  productFor,
  products,
  storeConfig,
  topups,
} from "../../../payments";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, describe, expect, it } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

const liveCatalog: Record<string, Record<string, unknown>> = {
  disposabl_monthly: {
    id: "disposabl_monthly",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 5, interval: "month" },
    items: [{ feature_id: "disposabl_credits", included: 750, reset: { interval: "month" } }],
  },
  disposabl_legacy_monthly: {
    id: "disposabl_legacy_monthly",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 5, interval: "month" },
    items: [{ feature_id: "disposabl_credits", included: 750, reset: { interval: "month" } }],
  },
  disposabl_factory: {
    id: "disposabl_factory",
    active: true,
    archived: false,
    add_on: false,
    price: { amount: 49, interval: "month" },
    items: [{ feature_id: "disposabl_credits", included: 10_000, reset: { interval: "month" } }],
  },
  disposabl_topup: {
    id: "disposabl_topup",
    active: true,
    archived: false,
    add_on: true,
    price: null,
    items: [
      {
        feature_id: "disposabl_credits",
        included: 0,
        reset: { interval: "one_off" },
        price: { amount: 5, interval: "one_off", billing_units: 500, billing_method: "prepaid" },
      },
    ],
  },
};

function mockAutumn(state: {
  subscriptions: Array<{ id: string; plan_id: string; status: string; past_due: boolean; expires_at: number | null }>;
  credits: number;
  calls?: Array<{ endpoint: string; body: Record<string, unknown> }>;
}) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const rawBody =
      init?.body !== undefined
        ? String(init.body)
        : input instanceof Request
          ? await input.clone().text()
          : "";
    const endpoint = reqUrl.replace("https://api.useautumn.com/v1/", "");
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    state.calls?.push({ endpoint, body });

    if (endpoint === "customers.get_or_create") {
      return Response.json({
        id: String(body.customer_id ?? "user_1"),
        created_at: Date.now(),
        env: "sandbox",
        name: null,
        email: null,
        fingerprint: null,
        metadata: {},
        send_email_receipts: false,
        billing_controls: {},
        licenses: [],
        subscriptions: state.subscriptions.map((s) => ({
          id: s.id,
          plan_id: s.plan_id,
          status: s.status,
          past_due: s.past_due,
          expires_at: s.expires_at,
          canceled_at: null,
          started_at: Date.now(),
          current_period_start: Date.now(),
          current_period_end: s.expires_at ?? Date.now() + 86_400_000,
          trial_ends_at: null,
          quantity: 1,
          auto_enable: true,
          add_on: false,
          default: false,
        })),
        purchases: [],
        balances: {
          disposabl_credits: {
            feature_id: "disposabl_credits",
            granted: state.credits,
            remaining: state.credits,
            usage: 0,
            unlimited: false,
            overage_allowed: false,
            max_purchase: null,
            next_reset_at: null,
            breakdown: [],
          },
        },
        flags: {},
      });
    }
    if (endpoint === "plans.get") {
      const plan = liveCatalog[String(body.plan_id)];
      if (!plan) return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
      const items = (plan.items as Array<Record<string, unknown>>).map((it) => ({
        unlimited: false,
        pooled: false,
        price: null,
        ...it,
        ...(it.price && typeof it.price === "object"
          ? { price: { max_purchase: null, ...(it.price as Record<string, unknown>) } }
          : {}),
      }));
      return Response.json({
        name: String(plan.id),
        description: null,
        group: null,
        version: 1,
        default: false,
        auto_enable: false,
        env: "sandbox",
        created_at: Date.now(),
        free_trial: null,
        config: {},
        metadata: {},
        ...plan,
        items,
      });
    }
    if (endpoint === "billing.attach") {
      if (body.redirect_mode === "always") {
        return Response.json({
          customer_id: String(body.customer_id ?? "user_1"),
          payment_url: "https://checkout.stripe.com/pay/cs_disposabl_test",
        });
      }
      const planId = String(body.plan_id);
      if (planId === "disposabl_topup") {
        state.credits += 500;
      } else {
        state.subscriptions.push({
          id: String(body.subscription_id ?? "web_sub"),
          plan_id: planId,
          status: "active",
          past_due: false,
          expires_at: typeof body.ends_at === "number" ? body.ends_at : null,
        });
        if (!(body.carry_over_balances as { enabled?: boolean } | undefined)?.enabled) {
          state.credits += planId === "disposabl_factory" ? 10_000 : 750;
        }
      }
      return Response.json({ customer_id: String(body.customer_id ?? "user_1") });
    }
    if (endpoint === "billing.update") {
      state.subscriptions = state.subscriptions.filter((s) => s.id !== body.subscription_id);
      return Response.json({ customer_id: String(body.customer_id ?? "user_1") });
    }
    if (endpoint === "billing.open_customer_portal") {
      return Response.json({
        customer_id: String(body.customer_id ?? "user_1"),
        url: "https://billing.stripe.com/p/session/disposabl_test",
      });
    }
    if (endpoint === "balances.check") {
      const req = Number(body.required_balance ?? 1);
      return Response.json({
        allowed: state.credits >= req,
        customer_id: String(body.customer_id ?? "user_1"),
        entity_id: null,
        required_balance: req,
        balance: {
          feature_id: "disposabl_credits",
          granted: state.credits,
          remaining: state.credits,
          usage: 0,
          unlimited: false,
          overage_allowed: false,
          max_purchase: null,
          next_reset_at: null,
          breakdown: [],
        },
        flag: null,
      });
    }
    if (endpoint === "balances.track" || endpoint === "track") {
      state.credits = Math.max(0, state.credits - Number(body.value ?? 0));
      return Response.json({
        customer_id: String(body.customer_id ?? "user_1"),
        entity_id: null,
        value: Number(body.value ?? 0),
        balance: {
          feature_id: "disposabl_credits",
          granted: state.credits,
          remaining: state.credits,
          usage: 0,
          unlimited: false,
          overage_allowed: false,
          max_purchase: null,
          next_reset_at: null,
          breakdown: [],
        },
      });
    }
    return new Response(`Unhandled ${endpoint}`, { status: 500 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function setupConvexPaymentsTest() {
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
  return t;
}

describe("Disposabl production payments wiring with @disposabl/kit", () => {
  const savedEnv = {
    AUTUMN_SECRET_KEY: process.env.AUTUMN_SECRET_KEY,
    STORE_WEBHOOK_SECRET: process.env.STORE_WEBHOOK_SECRET,
    APP_STORE_ISSUER_ID: process.env.APP_STORE_ISSUER_ID,
    APP_STORE_KEY_ID: process.env.APP_STORE_KEY_ID,
    APP_STORE_PRIVATE_KEY: process.env.APP_STORE_PRIVATE_KEY,
    GOOGLE_PLAY_SERVICE_ACCOUNT: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT,
    DISPOSABL_SITE_URL: process.env.DISPOSABL_SITE_URL,
    CONVEX_SITE_URL: process.env.CONVEX_SITE_URL,
    DISPOSABL_SANDBOX_PROVIDER: process.env.DISPOSABL_SANDBOX_PROVIDER,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("removes all three legacy payment tables while preserving SKUs, credit feature, and bundle IDs", () => {
    expect(schema.tables).not.toHaveProperty("testOrders");
    expect(schema.tables).not.toHaveProperty("legacySubscriptions");
    expect(schema.tables).not.toHaveProperty("storeAccounts");

    expect(paymentsEnabled).toBe(true);
    expect(catalog.creditFeature).toBe("disposabl_credits");
    expect(plans).toHaveLength(2);
    expect(topups).toHaveLength(1);
    expect(products).toHaveLength(3);
    expect(iosBundleId).toBe("dev.disposabl.mobile");
    expect(androidApplicationId).toBe("com.yastai.disposabl");
    expect(storeConfig.iosBundleId).toBe("dev.disposabl.mobile");
    expect(storeConfig.androidApplicationId).toBe("com.yastai.disposabl");

    const lite = productFor("credits_500_monthly")!;
    expect(lite.dollars).toBe(5);
    expect(lite.credits).toBe(750);
    expect(isSubscription(lite)).toBe(true);
    expect(autumnPlanId(lite, false)).toBe("disposabl_monthly");
    expect(autumnPlanId(lite, true)).toBe("disposabl_legacy_monthly");

    const factory = productFor("disposabl_factory")!;
    expect(factory.dollars).toBe(49);
    expect(factory.credits).toBe(10_000);
    expect(autumnPlanId(factory, false)).toBe("disposabl_factory");

    const topup = productFor("credits_500_topup")!;
    expect(topup.dollars).toBe(5);
    expect(topup.credits).toBe(500);
    expect(isSubscription(topup)).toBe(false);
    expect(autumnPlanId(topup, false)).toBe("disposabl_topup");

    expect(creditsFromUsage({ costUsd: 0.125 })).toBe(13);
  });

  it("runs Convex web, CLI, storeToken, and V8 credit metering actions end-to-end against Autumn", async () => {
    process.env.AUTUMN_SECRET_KEY = "am_sk_test_disposabl_local";
    process.env.DISPOSABL_SITE_URL = "https://www.disposabl.dev";
    delete process.env.APP_STORE_ISSUER_ID;
    delete process.env.APP_STORE_KEY_ID;
    delete process.env.APP_STORE_PRIVATE_KEY;
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;

    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const state = {
      subscriptions: [
        { id: "web_sub_1", plan_id: "disposabl_monthly", status: "active", past_due: false, expires_at: null },
      ],
      credits: 750,
      calls,
    };
    const restoreFetch = mockAutumn(state);
    try {
      const t = setupConvexPaymentsTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      // 1. Client current status + CLI balance (includes catalog products)
      const initial = await authed.action(api.payments.current, {});
      expect(initial).toEqual({
        credits: 750,
        plan: "credits_500_monthly",
        source: "web",
        sandbox: true,
        apple: false,
        google: false,
      });

      const cliBalance = await t.action(internal.payments.balance, { userId });
      expect(cliBalance).toMatchObject({
        credits: 750,
        plan: "credits_500_monthly",
        source: "web",
        sandbox: true,
      });
      expect(cliBalance.products).toHaveLength(3);

      // 2. Web & CLI Stripe checkout and billing portal links via Autumn
      const topupCheckout = await authed.action(api.payments.open, { productId: "credits_500_topup" });
      expect(topupCheckout.url).toBe("https://checkout.stripe.com/pay/cs_disposabl_test");
      const webPortal = await authed.action(api.payments.open, {});
      expect(webPortal.url).toBe("https://billing.stripe.com/p/session/disposabl_test");

      const cliCheckout = await t.action(internal.payments.checkout, {
        userId,
        productId: "disposabl_factory",
      });
      expect(cliCheckout).toEqual({
        url: "https://checkout.stripe.com/pay/cs_disposabl_test",
        productId: "disposabl_factory",
      });
      const cliPortal = await t.action(internal.payments.portal, { userId });
      expect(cliPortal.url).toBe("https://billing.stripe.com/p/session/disposabl_test");

      // 3. Opaque storeToken lives directly on users and resolves case-insensitively
      const token = await t.mutation(internal.payments.storeAccount, { userId });
      expect(token).toMatch(/^[0-9a-f-]{36}$/);
      expect(await t.mutation(internal.payments.storeAccount, { userId })).toBe(token);
      expect(await t.query(internal.payments.owner, { token: token.toUpperCase() })).toBe(userId);

      // 4. Pure V8 credit check & deduction via internal.payments.*
      const allowed = await t.action(internal.payments.checkCredits, { userId, required: 10 });
      expect(allowed).toEqual({ enabled: true, allowed: true, balance: 750, plan: null });
      const deducted = await t.action(internal.payments.deductCredits, {
        userId,
        credits: 25,
        idempotencyKey: "test:deduct:1",
      });
      expect(deducted).toEqual({ enabled: true, balance: 725, duplicate: false });
      const fractional = await t.action(internal.payments.deductCredits, {
        userId,
        credits: 0.25,
        idempotencyKey: "test:deduct:2",
      });
      expect(fractional).toEqual({ enabled: true, balance: 724.75, duplicate: false });
    } finally {
      restoreFetch();
    }
  });

  it("verifies Apple (dev.disposabl.mobile) and Google Play (com.yastai.disposabl) receipts, notifications, and sandbox fallback", async () => {
    const expires = Date.now() + 86_400_000;

    const appleSub = applePurchase(
      {
        productId: "credits_500_monthly",
        transactionId: "100001",
        originalTransactionId: "100000",
        bundleId: "dev.disposabl.mobile",
        environment: "Production",
        quantity: 1,
        appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      },
      "100001",
      false,
      storeConfig,
    );
    expect(appleSub.product.credits).toBe(750);
    expect(appleSub.account).toBe("550e8400-e29b-41d4-a716-446655440000");

    const googleFactory = googlePurchase(
      {
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "disposabl_factory",
            expiryTime: new Date(expires).toISOString(),
            latestSuccessfulOrderId: "GPA.1234",
            offerDetails: { basePlanId: "monthly" },
          },
        ],
      },
      true,
      false,
      "hash-1",
      storeConfig,
    );
    expect(googleFactory.product.credits).toBe(10_000);

    const playRtdn = notification(
      {
        message: {
          data: Buffer.from(
            JSON.stringify({
              packageName: "com.yastai.disposabl",
              oneTimeProductNotification: { purchaseToken: "tok_1234567890123456" },
            }),
          ).toString("base64"),
        },
      },
      storeConfig,
    );
    expect(playRtdn).toEqual({
      store: "google",
      token: "tok_1234567890123456",
      subscription: false,
    });

    // Wrong package name is ignored
    expect(
      notification(
        {
          message: {
            data: Buffer.from(
              JSON.stringify({
                packageName: "com.other.app",
                oneTimeProductNotification: { purchaseToken: "tok_1234567890123456" },
              }),
            ).toString("base64"),
          },
        },
        storeConfig,
      ),
    ).toBeNull();

    // Apple Production -> Sandbox 404 fallback + apple_sandbox_ isolation in Autumn
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const payloadB64 = Buffer.from(
      JSON.stringify({
        productId: "disposabl_factory",
        transactionId: "2000000999",
        originalTransactionId: "2000000111",
        bundleId: "dev.disposabl.mobile",
        environment: "Sandbox",
        quantity: 1,
        appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      }),
    ).toString("base64url");
    const fakeJws = `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${payloadB64}.sig`;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://api.storekit.apple.com/")) {
        return new Response(JSON.stringify({ errorCode: 4040010 }), { status: 404 });
      }
      if (url.startsWith("https://api.storekit-sandbox.apple.com/")) {
        return Response.json({ signedTransactionInfo: fakeJws });
      }
      return new Response("Unexpected", { status: 500 });
    }) as typeof fetch;

    try {
      const { purchase } = await verify(
        {
          APP_STORE_ISSUER_ID: "issuer-uuid",
          APP_STORE_KEY_ID: "KEY1234567",
          APP_STORE_PRIVATE_KEY: pem,
        },
        { store: "apple", token: "2000000999", subscription: true },
        false,
        storeConfig,
      );
      expect(purchase.sandbox).toBe(true);
      expect(purchase.product.id).toBe("disposabl_factory");

      const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
      const state = { subscriptions: [], credits: 0, calls };
      const restoreAutumn = mockAutumn(state);
      try {
        await billing("am_sk_live_testkey", "user_tf", billingConfig).sync(purchase);
        const attachCall = calls.find((c) => c.endpoint === "billing.attach");
        expect(attachCall?.body.subscription_id).toBe("apple_sandbox_2000000999");
        expect(state.credits).toBe(10_000);
      } finally {
        restoreAutumn();
      }
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(storeReady({ GOOGLE_PLAY_SERVICE_ACCOUNT: "{}" }, "google")).toBe(true);
  });

  it("runs mobile prepare -> sync -> balance and /payments/store webhook end-to-end", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

    process.env.AUTUMN_SECRET_KEY = "am_sk_test_disposabl_mobile";
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    process.env.STORE_WEBHOOK_SECRET = "webhook_secret_42";
    process.env.APP_STORE_ISSUER_ID = "issuer-uuid";
    process.env.APP_STORE_KEY_ID = "KEY1234567";
    process.env.APP_STORE_PRIVATE_KEY = pem;

    const expires = Date.now() + 30 * 86_400_000;
    const state = {
      subscriptions: [] as Array<{
        id: string;
        plan_id: string;
        status: string;
        past_due: boolean;
        expires_at: number | null;
      }>,
      credits: 0,
    };
    const restoreAutumn = mockAutumn(state);
    const autumnFetch = globalThis.fetch;

    const makeJws = (payload: Record<string, unknown>) =>
      `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

    let boundToken = "";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.storekit-sandbox.apple.com/inApps/v1/transactions/500001") {
        return Response.json({
          signedTransactionInfo: makeJws({
            productId: "disposabl_factory",
            transactionId: "500001",
            originalTransactionId: "500001",
            bundleId: "dev.disposabl.mobile",
            environment: "Sandbox",
            quantity: 1,
            appAccountToken: boundToken,
            type: "Auto-Renewable Subscription",
            expiresDate: expires,
          }),
        });
      }
      if (url === "https://api.storekit-sandbox.apple.com/inApps/v1/transactions/500002") {
        return Response.json({
          signedTransactionInfo: makeJws({
            productId: "credits_500_topup",
            transactionId: "500002",
            originalTransactionId: "500002",
            bundleId: "dev.disposabl.mobile",
            environment: "Sandbox",
            quantity: 1,
            appAccountToken: boundToken,
            type: "Consumable",
          }),
        });
      }
      return autumnFetch(input, init);
    }) as typeof fetch;

    try {
      const t = setupConvexPaymentsTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      // 1. Mobile client prepares a purchase and receives the user's opaque storeToken UUID
      boundToken = await authed.action(api.payments.prepare, {
        store: "apple",
        productId: "disposabl_factory",
      });
      expect(boundToken).toMatch(/^[0-9a-f-]{36}$/);

      // 2. Mobile client syncs the StoreKit transaction and credits appear in Autumn
      await authed.action(api.payments.sync, {
        receipt: { store: "apple", token: "500001", subscription: true },
      });
      const afterSub = await authed.action(api.payments.current, {});
      expect(afterSub).toMatchObject({
        credits: 10_000,
        plan: "disposabl_factory",
        source: "apple",
        apple: true,
      });

      // 3. Store webhook rejects missing/invalid secret and credits a recognized Apple top-up
      const unauth = await t.fetch("/payments/store", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(unauth.status).toBe(401);

      const wrongSecret = await t.fetch("/payments/store?token=wrong", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(wrongSecret.status).toBe(401);

      const signedTx = makeJws({
        transactionId: "500002",
        bundleId: "dev.disposabl.mobile",
        productId: "credits_500_topup",
      });
      const signedPayload = makeJws({ data: { signedTransactionInfo: signedTx } });
      const webhookRes = await t.fetch("/payments/store?token=webhook_secret_42", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signedPayload }),
      });
      expect(webhookRes.status).toBe(204);

      const afterTopup = await authed.action(api.payments.current, {});
      expect(afterTopup.credits).toBe(10_500);
    } finally {
      restoreAutumn();
    }
  });

  it("syncs realtime liveBalance on current, debits, monotonic updates, and gates Canvas heartbeat on zero credits", async () => {
    process.env.AUTUMN_SECRET_KEY = "am_sk_test_disposabl_realtime";
    process.env.DISPOSABL_SITE_URL = "https://www.disposabl.dev";
    process.env.DISPOSABL_SANDBOX_PROVIDER = "cubicle";

    const state = {
      subscriptions: [
        { id: "web_sub_1", plan_id: "disposabl_monthly", status: "active", past_due: false, expires_at: null },
      ],
      credits: 488.997241,
    };
    const restoreAutumn = mockAutumn(state);
    try {
      const t = setupConvexPaymentsTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      // Initially no cached snapshot exists
      expect(await authed.query(api.billing.liveBalance, {})).toBeNull();

      // billing.current hydrates liveBalances and returns rounded integer credits
      const current = await authed.action(api.billing.current, {});
      expect(current.credits).toBe(489);
      expect(current.plan).toBe("credits_500_monthly");

      const live1 = await authed.query(api.billing.liveBalance, {});
      expect(live1).toMatchObject({
        credits: 489,
        plan: "credits_500_monthly",
        source: "web",
      });

      // Debit via retryDeduct immediately pushes the rounded post-debit balance to liveBalance
      await t.action(internal.billing.retryDeduct, {
        userId,
        credits: 2.476172,
        key: "req-live-1",
        kind: "ai",
      });
      const live2 = await authed.query(api.billing.liveBalance, {});
      expect(live2?.credits).toBe(487); // Math.round(486.521069) = 487
      expect(live2?.plan).toBe("credits_500_monthly");

      // Canvas heartbeat rejects fail-closed when credits reach 0 and updates liveBalance
      state.credits = 0;
      await expect(
        t.action(internal.agent.sandbox.canvasHeartbeat, { userId, ttlSeconds: 600 }),
      ).rejects.toThrow("Out of credits. Add credits to continue.");
      const liveZero = await authed.query(api.billing.liveBalance, {});
      expect(liveZero?.credits).toBe(0);

      // Synthetic timeline verifying overlapping reads & debits ordering
      const t0 = (liveZero?.updatedAt ?? Date.now()) + 10_000;
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 500,
        kind: "read",
        startedAt: t0 + 10,
        completedAt: t0 + 20,
      });
      expect((await authed.query(api.billing.liveBalance, {}))?.credits).toBe(500);

      // Overlapping debit started BEFORE the refresh above, but completed AFTER it with 490:
      // the debit MUST win instead of being rejected by start-time ordering.
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 490,
        kind: "debit",
        startedAt: t0,
        completedAt: t0 + 30,
      });
      expect((await authed.query(api.billing.liveBalance, {}))?.credits).toBe(490);

      // Reverse overlap: a slow refresh that started during the debit and finished after it
      // must NOT overwrite the post-debit balance with stale 500 credits.
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 500,
        kind: "read",
        startedAt: t0 + 15,
        completedAt: t0 + 40,
      });
      expect((await authed.query(api.billing.liveBalance, {}))?.credits).toBe(490);

      // Two overlapping debits arriving out of order converge to the lower balance.
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 485,
        kind: "debit",
        startedAt: t0 + 20,
        completedAt: t0 + 35,
      });
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 492,
        kind: "debit",
        startedAt: t0 + 18,
        completedAt: t0 + 45,
      });
      expect((await authed.query(api.billing.liveBalance, {}))?.credits).toBe(485);

      // A refresh that starts AFTER the debit completes picks up external top-ups, and an even
      // older delayed debit that finished before that refresh started cannot clobber it.
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 985,
        kind: "read",
        startedAt: t0 + 50,
        completedAt: t0 + 60,
      });
      await t.mutation(internal.billing.recordBalance, {
        userId,
        credits: 480,
        kind: "debit",
        startedAt: t0 + 10,
        completedAt: t0 + 45,
      });
      expect((await authed.query(api.billing.liveBalance, {}))?.credits).toBe(985);
    } finally {
      restoreAutumn();
    }
  });
});
