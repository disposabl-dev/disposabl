import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { autumnPlanId, billing } from "@disposabl/kit/server/payments/autumn";
import { storeReady, testStoreEnabled } from "@disposabl/kit/server/payments/config";
import { verifyLegacyRestore } from "@disposabl/kit/server/payments/legacy";
import { applePurchase, googlePurchase, notification, verify } from "@disposabl/kit/server/payments/stores";
import { androidApplicationId, iosBundleId, paymentsEnabled } from "@disposabl/legacy-ui/features";
import {
  billingConfig,
  catalog,
  creditsFromUsage,
  isSubscription,
  legacyRestoreConfig,
  plans,
  productFor,
  products,
  storeConfig,
  topups,
} from "@disposabl/legacy-ui/payments";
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
    STORE_TEST_MODE: process.env.STORE_TEST_MODE,
    STORE_WEBHOOK_SECRET: process.env.STORE_WEBHOOK_SECRET,
    APP_STORE_ISSUER_ID: process.env.APP_STORE_ISSUER_ID,
    APP_STORE_KEY_ID: process.env.APP_STORE_KEY_ID,
    APP_STORE_PRIVATE_KEY: process.env.APP_STORE_PRIVATE_KEY,
    GOOGLE_PLAY_SERVICE_ACCOUNT: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT,
    PUBLISHING_WEBHOOK_ORIGIN: process.env.PUBLISHING_WEBHOOK_ORIGIN,
    CONVEX_SITE_URL: process.env.CONVEX_SITE_URL,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("preserves Disposabl catalog SKUs, credit feature, bundle IDs, and Apple App ID", () => {
    expect(paymentsEnabled).toBe(true);
    expect(catalog.creditFeature).toBe("disposabl_credits");
    expect(plans).toHaveLength(2);
    expect(topups).toHaveLength(1);
    expect(products).toHaveLength(3);
    expect(iosBundleId).toBe("dev.disposabl.mobile");
    expect(androidApplicationId).toBe("com.yastai.disposabl");
    expect(storeConfig.iosBundleId).toBe("dev.disposabl.mobile");
    expect(storeConfig.androidApplicationId).toBe("com.yastai.disposabl");
    expect(legacyRestoreConfig).toEqual({
      iosBundleId: "dev.disposabl.mobile",
      appleAppId: 6805446871,
    });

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

  it("runs Convex payments actions (current, checkout, portal, testStore) end-to-end against Autumn", async () => {
    process.env.AUTUMN_SECRET_KEY = "am_sk_test_disposabl_local";
    process.env.STORE_TEST_MODE = "simulate";
    process.env.PUBLISHING_WEBHOOK_ORIGIN = "https://www.disposabl.dev";
    delete process.env.APP_STORE_ISSUER_ID;
    delete process.env.APP_STORE_KEY_ID;
    delete process.env.APP_STORE_PRIVATE_KEY;
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;

    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const state = {
      subscriptions: [] as Array<{ id: string; plan_id: string; status: string; past_due: boolean; expires_at: number | null }>,
      credits: 0,
      calls,
    };
    const restoreFetch = mockAutumn(state);
    try {
      const t = setupConvexPaymentsTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });

      // 1. Initial status shows 0 credits, sandbox=true, testStores=['apple','google']
      const initial = await authed.action(api.payments.current, {});
      expect(initial).toEqual({
        credits: 0,
        plan: null,
        source: null,
        sandbox: true,
        apple: false,
        google: false,
        testStores: ["apple", "google"],
      });

      // 2. Web checkout creates a Stripe checkout URL for top-up and subscription
      const topupCheckout = await authed.action(api.payments.open, { productId: "credits_500_topup" });
      expect(topupCheckout.url).toBe("https://checkout.stripe.com/pay/cs_disposabl_test");
      const subCheckout = await authed.action(api.payments.open, { productId: "credits_500_monthly" });
      expect(subCheckout.url).toBe("https://checkout.stripe.com/pay/cs_disposabl_test");

      // 3. Simulated mobile Test Store purchase flow (begin -> confirm -> status -> endSubscription)
      const orderId = await authed.mutation(api.testStore.begin, {
        store: "apple",
        productId: "credits_500_monthly",
      });
      await authed.action(api.testStore.confirm, { id: orderId });
      const afterTestSub = await authed.action(api.payments.current, {});
      expect(afterTestSub.credits).toBe(750);
      expect(afterTestSub.plan).toBe("credits_500_monthly");
      expect(afterTestSub.source).toBe("test");

      // 4. Credit check & deduction via internal.stores.*
      const allowed = await t.action(internal.stores.checkCredits, { userId, required: 10 });
      expect(allowed).toEqual({ enabled: true, allowed: true, balance: 750, plan: null });
      const deducted = await t.action(internal.stores.deductCredits, {
        userId,
        credits: 25,
        idempotencyKey: "test:deduct:1",
      });
      expect(deducted).toEqual({ enabled: true, balance: 725, duplicate: false });
      const fractional = await t.action(internal.stores.deductCredits, {
        userId,
        credits: 0.25,
        idempotencyKey: "test:deduct:2",
      });
      expect(fractional).toEqual({ enabled: true, balance: 724.75, duplicate: false });

      // 5. End simulated test subscription cleanly
      await authed.action(api.testStore.endSubscription, {});
      const afterEnd = await authed.action(api.payments.current, {});
      expect(afterEnd.plan).toBeNull();
      expect(afterEnd.source).toBeNull();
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
    expect(appleSub.legacyOwnership).toBe(false);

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

    // Legacy Google restore passes cleanly with Disposabl legacyRestoreConfig
    await expect(
      verifyLegacyRestore(
        { store: "google", token: "tok_legacy_1234567890", subscription: true, restore: true },
        {
          store: "google",
          account: "hash-legacy",
          legacyOwnership: true,
          sandbox: false,
          product: productFor("credits_500_monthly")!,
          order: "GPA.LEG.1",
          expires,
          revoked: false,
        },
        false,
        legacyRestoreConfig,
      ),
    ).resolves.toBeUndefined();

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
        inAppOwnershipType: "PURCHASED",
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
        { store: "apple", token: "2000000999", subscription: true, signedTransaction: fakeJws },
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
    expect(testStoreEnabled({ AUTUMN_SECRET_KEY: "am_sk_live_123", STORE_TEST_MODE: "simulate" }, "apple")).toBe(false);
  });

  it("guards /payments/store webhook endpoint with STORE_WEBHOOK_SECRET", async () => {
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    process.env.STORE_WEBHOOK_SECRET = "webhook_secret_42";
    const t = setupConvexPaymentsTest();

    const unauth = await t.fetch("/payments/store", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(401);

    const wrongSecret = await t.fetch("/payments/store?key=wrong", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(wrongSecret.status).toBe(401);

    const ignoredPayload = await t.fetch("/payments/store?key=webhook_secret_42", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(ignoredPayload.status).toBe(204);
  });
});
