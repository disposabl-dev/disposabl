import { describe, expect, it } from "bun:test";
import {
  creditsFromUsage,
  isSubscription,
  plans,
  productFor,
  products,
  topups,
} from "../payments";
import { autumnPlanId, billing } from "../server/payments/autumn";
import { storeReady, testStoreEnabled } from "../server/payments/config";
import { applePurchase, googlePurchase, notification, verify } from "../server/payments/stores";
import { androidApplicationId, iosBundleId } from "../features";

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
    const reqMethod = init?.method ?? (input instanceof Request ? input.method : "POST");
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
          payment_url: "https://checkout.stripe.com/pay/cs_test_123",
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
        state.credits += planId === "disposabl_factory" ? 10_000 : 750;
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
        url: "https://billing.stripe.com/p/session/test",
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
    return new Response(`Unhandled ${reqMethod} ${endpoint}`, { status: 500 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

describe("Disposabl billing catalog and rules", () => {
  it("matches the exact simple billing rules ($5/750, $49/10k, $5/500 top-up)", () => {
    expect(plans).toHaveLength(2);
    expect(topups).toHaveLength(1);
    expect(products).toHaveLength(3);

    const lite = productFor("credits_500_monthly")!;
    expect(lite.name).toBe("Lite");
    expect(lite.dollars).toBe(5);
    expect(lite.credits).toBe(750);
    expect(isSubscription(lite)).toBe(true);
    expect(autumnPlanId(lite, false)).toBe("disposabl_monthly");

    const factory = productFor("disposabl_factory")!;
    expect(factory.name).toBe("Factory");
    expect(factory.dollars).toBe(49);
    expect(factory.credits).toBe(10_000);
    expect(isSubscription(factory)).toBe(true);
    expect(autumnPlanId(factory, false)).toBe("disposabl_factory");

    const topup = productFor("credits_500_topup")!;
    expect(topup.dollars).toBe(5);
    expect(topup.credits).toBe(500);
    expect(isSubscription(topup)).toBe(false);
    expect(autumnPlanId(topup, false)).toBe("disposabl_topup");
  });

  it("computes deterministic credits from gateway cost and token usage", () => {
    expect(creditsFromUsage({})).toBe(0);
    expect(creditsFromUsage({ costUsd: 0.01 })).toBe(1);
    expect(creditsFromUsage({ costUsd: 0.125 })).toBe(13);
    expect(creditsFromUsage({ inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000 })).toBe(15);
  });

  it("allows $5 top-up both without and with an active subscription, and supports plan upgrades", async () => {
    const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
    const state = { subscriptions: [], credits: 0, calls };
    const restore = mockAutumn(state);
    try {
      const customer = billing("am_sk_live_testkey", "user_1");
      // One-time $5 top-up works with NO active subscription!
      const topupUrl = await customer.checkout("credits_500_topup", "https://www.disposabl.dev");
      expect(topupUrl).toStartWith("https://");

      // Sync a $5 top-up from Apple with no subscription active
      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: productFor("credits_500_topup")!,
        order: "tx_topup_1",
        revoked: false,
      });
      expect(state.credits).toBe(500);

      // Sync Starter $5/mo (750 credits)
      const expires = Date.now() + 30 * 86_400_000;
      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: productFor("credits_500_monthly")!,
        order: "tx_sub_1",
        expires,
        revoked: false,
      });
      expect(state.credits).toBe(1250);

      // Upgrade Starter -> Pro ($49/mo · 10,000 credits) on the same store
      await customer.sync({
        store: "apple",
        account: "acct-uuid",
        product: productFor("disposabl_factory")!,
        order: "tx_sub_2",
        expires: expires + 86_400_000,
        revoked: false,
      });
      expect(state.credits).toBe(11_250);

      // Deduct credits idempotently with labeled metadata (AI vs sandbox)
      await customer.trackCredits(25, {
        idempotencyKey: "thread1:1:s0",
        properties: { kind: "ai", description: "AI usage (test-model)" },
      });
      expect(state.credits).toBe(11_225);
      const trackCall = calls.find((c) => c.endpoint === "balances.track");
      expect(trackCall?.body.idempotency_key).toBe("thread1:1:s0");
      expect(trackCall?.body.overage_behavior).toBe("cap");
      expect(trackCall?.body.properties).toEqual({
        kind: "ai",
        description: "AI usage (test-model)",
      });

      await customer.trackCredits(3, {
        idempotencyKey: "sandbox:user1:123:heartbeat",
        properties: { kind: "sandbox", description: "Sandbox compute (3 min)", minutes: 3 },
      });
      expect(state.credits).toBe(11_222);
      const sbCheck = await customer.checkCredits(1);
      expect(sbCheck.allowed).toBe(true);
      expect(sbCheck.balance).toBe(11_222);
    } finally {
      restore();
    }
  });

  it("never enables test store mode on live keys or configured real stores", () => {
    expect(testStoreEnabled({ AUTUMN_SECRET_KEY: "am_sk_live_123", STORE_TEST_MODE: "simulate" }, "apple")).toBe(false);
    expect(testStoreEnabled({ AUTUMN_SECRET_KEY: "am_sk_test_123", STORE_TEST_MODE: "simulate" }, "apple")).toBe(true);
    expect(
      testStoreEnabled(
        { AUTUMN_SECRET_KEY: "am_sk_test_123", STORE_TEST_MODE: "simulate", APP_STORE_KEY_ID: "K1" },
        "apple",
      ),
    ).toBe(false);
    expect(storeReady({ GOOGLE_PLAY_SERVICE_ACCOUNT: "{}" }, "google")).toBe(true);
  });
});

describe("Native store receipt verification (Apple & Google Play)", () => {
  it("verifies Apple UUID-bound new purchases and pre-UUID legacy $5 restores against dev.disposabl.mobile", () => {
    expect(iosBundleId).toBe("dev.disposabl.mobile");
    const expires = Date.now() + 86_400_000;

    // New UUID-bound $5/mo subscription
    const modern = applePurchase(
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
    );
    expect(modern.legacyOwnership).toBe(false);
    expect(modern.account).toBe("550e8400-e29b-41d4-a716-446655440000");
    expect(modern.product.credits).toBe(750);

    // Pre-UUID legacy $5/mo subscription restore
    const legacy = applePurchase(
      {
        productId: "credits_500_monthly",
        transactionId: "100002",
        originalTransactionId: "99999",
        bundleId: "dev.disposabl.mobile",
        environment: "Production",
        quantity: 1,
        inAppOwnershipType: "PURCHASED",
        type: "Auto-Renewable Subscription",
        expiresDate: expires,
      },
      "100002",
      false,
    );
    expect(legacy.legacyOwnership).toBe(true);
    expect(legacy.account).toBe("99999");

    // Rejects wrong bundle ID
    expect(() =>
      applePurchase(
        {
          productId: "credits_500_topup",
          transactionId: "100003",
          bundleId: "dev.disposabl.one",
          environment: "Production",
          quantity: 1,
          appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
          type: "Consumable",
        },
        "100003",
        false,
      ),
    ).toThrow();
  });

  it("verifies Google Play Pro ($49/mo) and $5 top-up against com.yastai.disposabl", () => {
    expect(androidApplicationId).toBe("com.yastai.disposabl");
    const sub = googlePurchase(
      {
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "disposabl_factory",
            expiryTime: new Date(Date.now() + 86_400_000).toISOString(),
            latestSuccessfulOrderId: "GPA.1234",
            offerDetails: { basePlanId: "monthly" },
          },
        ],
      },
      true,
      false,
      "hash1",
    );
    expect(sub.product.dollars).toBe(49);
    expect(sub.product.credits).toBe(10_000);
    expect(sub.legacyOwnership).toBe(false);

    const topup = googlePurchase(
      {
        obfuscatedExternalAccountId: "acct-uuid",
        purchaseStateContext: { purchaseState: "PURCHASED" },
        productLineItem: [
          {
            productId: "credits_500_topup",
            productOfferDetails: { quantity: 1, consumptionState: "CONSUMPTION_STATE_YET_TO_BE_CONSUMED" },
          },
        ],
      },
      false,
      false,
      "hash2",
    );
    expect(topup.product.dollars).toBe(5);
    expect(topup.product.credits).toBe(500);

    // RTDN notification parses com.yastai.disposabl and ignores other packages
    const playRtdn = notification({
      message: {
        data: Buffer.from(
          JSON.stringify({
            packageName: "com.yastai.disposabl",
            oneTimeProductNotification: { purchaseToken: "tok_1234567890123456" },
          }),
        ).toString("base64"),
      },
    });
    expect(playRtdn).toEqual({
      store: "google",
      token: "tok_1234567890123456",
      subscription: false,
    });
  });

  it("falls back to Apple Sandbox on 404 in production (TestFlight & App Review) and isolates sandbox subscription IDs", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();

    const expires = Date.now() + 5 * 60_000;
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

    const requestedUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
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
      );
      expect(requestedUrls).toEqual([
        "https://api.storekit.apple.com/inApps/v1/transactions/2000000999",
        "https://api.storekit-sandbox.apple.com/inApps/v1/transactions/2000000999",
      ]);
      expect(purchase.sandbox).toBe(true);
      expect(purchase.legacyOwnership).toBe(true);
      expect(purchase.account).toBe("2000000111");
      expect(purchase.product.id).toBe("disposabl_factory");

      // Confirm Autumn sync isolates sandbox transaction IDs with apple_sandbox_ prefix
      const calls: Array<{ endpoint: string; body: Record<string, unknown> }> = [];
      const state = { subscriptions: [], credits: 0, calls };
      const restoreAutumn = mockAutumn(state);
      try {
        await billing("am_sk_live_testkey", "user_tf").sync(purchase);
        const attachCall = calls.find((c) => c.endpoint === "billing.attach");
        expect(attachCall?.body.subscription_id).toBe("apple_sandbox_2000000999");
        expect(state.credits).toBe(10_000);
      } finally {
        restoreAutumn();
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("allows Google Play license-tester purchases on production while rejecting live purchases on test deployments", () => {
    const expires = new Date(Date.now() + 86_400_000).toISOString();
    const licenseTesterSub = googlePurchase(
      {
        testPurchaseContext: {},
        externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
        subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
        lineItems: [
          {
            productId: "credits_500_monthly",
            expiryTime: expires,
            latestSuccessfulOrderId: "GPA.TEST.1",
            offerDetails: { basePlanId: "monthly" },
          },
        ],
      },
      true,
      false,
      "hash-test",
    );
    expect(licenseTesterSub.sandbox).toBe(true);
    expect(licenseTesterSub.product.id).toBe("credits_500_monthly");

    // Test deployments (sandbox=true) must still reject real production purchases
    expect(() =>
      googlePurchase(
        {
          externalAccountIdentifiers: { obfuscatedExternalAccountId: "acct-uuid" },
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          lineItems: [
            {
              productId: "credits_500_monthly",
              expiryTime: expires,
              latestSuccessfulOrderId: "GPA.LIVE.1",
              offerDetails: { basePlanId: "monthly" },
            },
          ],
        },
        true,
        true,
        "hash-live",
      ),
    ).toThrow();
  });
});
