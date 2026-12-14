import { catalog } from "./catalog";
import { afterEach, expect, test } from "bun:test";
import { project } from "../features";
import { legacyPlan, plans, topups, productFor, storeProductFor } from "../payments";
import { autumnPlanId, billing, type VerifiedPurchase } from "../server/payments/autumn";
import { applePurchase, googlePurchase, notification } from "../server/payments/stores";

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const customer = billing("am_sk_test_fixture", "signed-in");
const site = "https://preview.example.com";
const expiry = Date.now() + 3_600_000;
const active = { id: "sub_1", plan_id: "disposabl_monthly", status: "active", expires_at: expiry };
const sale: VerifiedPurchase = {
  store: "apple",
  account: "account",
  product: plans[0],
  order: "123",
  expires: expiry,
  revoked: false,
};

function simulate(subscriptions: object[] = [], duplicate = false) {
  const requests: { method: string; data: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input, init) => {
    const data = JSON.parse(String(init?.body));
    const method = String(input).split("/v1/")[1]!;
    requests.push({ method, data });
    if (method === "plans.get")
      return Response.json(
        catalog(
          String(data.plan_id),
          !new Headers(init?.headers).get("authorization")?.includes("am_sk_live_"),
        ),
      );
    if (method === "customers.get_or_create") {
      return Response.json({ subscriptions, balances: { disposabl_credits: { remaining: 319 } } });
    }
    if (duplicate) return Response.json({ code: "duplicate_subscription_id" }, { status: 409 });
    return Response.json({ payment_url: "https://checkout.stripe.com/test" });
  }) as typeof fetch;
  return requests;
}

test("only the two monthly plans and five fixed top-ups are sold", () => {
  expect(plans.map(({ dollars, credits }) => [dollars, credits])).toEqual([
    [5, 500],
    [99, 10000],
  ]);
  expect(topups.map(({ dollars, credits }) => [dollars, credits])).toEqual([
    [5, 500],
    [10, 1000],
    [25, 2500],
    [50, 5000],
    [100, 10000],
  ]);
});

test("hosted checkout is payment-gated and ignores unrecognized products", async () => {
  const requests = simulate();
  await expect(customer.checkout("disposabl_topup_999", site)).rejects.toThrow("Unknown product");
  expect(requests).toHaveLength(0);
  for (const plan of plans) {
    await customer.checkout(plan.id, site);
    expect(requests.at(-1)?.data).toEqual({
      plan_id: autumnPlanId(plan, true),
      customer_id: "signed-in",
      redirect_mode: "always",
      enable_plan: "on_payment",
      success_url: site + "/sign-in",
    });
  }
});

test("top-ups require a current paid plan at checkout and when granting store credits", async () => {
  for (const subscriptions of [
    [],
    [{ ...active, expires_at: 100 }],
    [{ ...active, status: "scheduled" }],
    [{ ...active, past_due: true }],
    [{ ...active, plan_id: "unrelated" }],
  ]) {
    const requests = simulate(subscriptions);
    await expect(customer.checkout(topups[0]!.id, site)).rejects.toThrow("active subscription");
    await expect(customer.sync({ ...sale, product: topups[0]!, expires: undefined })).rejects.toThrow(
      "active subscription",
    );
    expect(requests.every((r) => r.method === "customers.get_or_create")).toBe(true);
  }
});

test("paid accounts can top up, but cannot start a second subscription", async () => {
  const requests = simulate([active]);
  await expect(customer.check(plans[1].id)).rejects.toThrow("already have");
  await expect(customer.sync(sale)).rejects.toThrow("Another subscription");
  expect(await customer.status({})).toMatchObject({
    plan: plans[0].id,
    credits: 319,
    source: "web",
    sandbox: true,
  });
  for (const item of topups) {
    await customer.checkout(item.id, site);
    expect(requests.at(-1)?.data).toMatchObject({
      plan_id: "disposabl_topup",
      feature_quantities: [{ feature_id: "disposabl_credits", quantity: item.credits, adjustable: false }],
    });
  }
});

test("sync identifies a store period once, without a second charge, and scopes refunds", async () => {
  const first = simulate();
  await customer.sync(sale);
  expect(first.at(-1)).toEqual({
    method: "billing.attach",
    data: {
      plan_id: "disposabl_monthly",
      customer_id: "signed-in",
      subscription_id: "apple_123",
      ends_at: expiry,
      no_billing_changes: true,
    },
  });
  const replay = simulate([{ ...active, id: "apple_123" }]);
  await customer.sync(sale);
  await customer.sync({ ...sale, order: "older", expires: expiry - 1 });
  await customer.sync({ ...sale, order: "old-refund", revoked: true });
  expect(replay.every((r) => r.method === "customers.get_or_create")).toBe(true);
  await customer.sync({ ...sale, revoked: true });
  expect(replay.at(-1)?.data).toMatchObject({
    subscription_id: "apple_123",
    cancel_action: "cancel_immediately",
    no_billing_changes: true,
  });
  const duplicate = simulate([active], true);
  await customer.sync({ ...sale, product: topups[0]!, expires: undefined });
  expect(duplicate.at(-1)?.data).toMatchObject({ subscription_id: "apple_123", no_billing_changes: true });
});

test("only matching Apple app, environment, product and transaction are accepted", () => {
  const transaction = {
    productId: sale.product.id,
    bundleId: project.id,
    quantity: 1,
    environment: "Sandbox",
    appAccountToken: "ACCOUNT",
    transactionId: "123",
    expiresDate: expiry,
    type: "Auto-Renewable Subscription",
  };
  expect(applePurchase(transaction, "123", true)).toEqual(sale);
  expect(() => applePurchase(transaction, "123", false)).toThrow();
  expect(() => applePurchase(transaction, "456", true)).toThrow();
  for (const bad of [
    { productId: "free" },
    { bundleId: "other" },
    { appAccountToken: null },
    { expiresDate: undefined },
  ]) {
    expect(() => applePurchase({ ...transaction, ...bad }, "123", true)).toThrow();
  }
});

test("Google requires completed single purchases and matching test mode", () => {
  const order = {
    productLineItem: [{ productId: topups[2]!.id }],
    testPurchaseContext: {},
    obfuscatedExternalAccountId: "account",
    purchaseStateContext: { purchaseState: "PURCHASED" },
  };
  expect(googlePurchase(order, false, true, "hash").product.credits).toBe(2500);
  expect(() => googlePurchase(order, false, false, "hash")).toThrow();
  expect(() =>
    googlePurchase({ ...order, purchaseStateContext: { purchaseState: "PENDING" } }, false, true, "hash"),
  ).toThrow();
  const sub = {
    externalAccountIdentifiers: { obfuscatedExternalAccountId: "account" },
    subscriptionState: "SUBSCRIPTION_STATE_CANCELED",
    lineItems: [
      {
        productId: plans[1].id,
        latestSuccessfulOrderId: "GPA.abc..1",
        expiryTime: new Date(expiry).toISOString(),
        offerDetails: { basePlanId: "monthly" },
      },
    ],
  };
  expect(googlePurchase(sub, true, false, "hash")).toMatchObject({
    revoked: false,
    order: "GPA.abc..1",
    expires: expiry,
  });
  expect(() => googlePurchase(sub, true, true, "hash")).toThrow();
});

test("notifications only identify what to fetch from the store", () => {
  const push = (packageName: string) => ({
    message: {
      data: btoa(
        JSON.stringify({
          packageName,
          subscriptionNotification: { purchaseToken: "receipt" },
          userId: "forged",
          credits: 999999,
        }),
      ),
    },
  });
  expect(project.androidId).toBe("com.yastai.disposabl");
  expect(notification(push(project.id))).toBeNull();
  expect(notification(push(project.androidId))).toEqual({
    store: "google",
    token: "receipt",
    subscription: true,
  });
});

test("mismatched catalog cannot take a payment or replace an existing subscription", async () => {
  const previous = catalog("disposabl_monthly");
  previous.items[0]!.included = 750;
  const calls: string[] = [];
  globalThis.fetch = (async (input) => {
    const method = String(input).split("/v1/")[1]!;
    calls.push(method);
    if (method === "plans.get") return Response.json(previous);
    return Response.json({ subscriptions: [] });
  }) as typeof fetch;
  await expect(customer.checkout(plans[0].id, site)).rejects.toThrow("do not match");
  await expect(customer.sync(sale)).rejects.toThrow("do not match");
  expect(calls.filter((name) => name.startsWith("billing."))).toEqual([]);
});

test("the published ID restores 750 credits and never appears in checkout", async () => {
  expect(project.id).toBe("dev.disposabl.mobile");
  expect(productFor("credits_500_monthly")).toBeUndefined();
  expect(storeProductFor("credits_500_monthly")).toEqual({ ...legacyPlan, credits: 750 });
  expect(topups[0]!.id).toBe("credits_500_topup");
  for (const sandbox of [true, false]) {
    const bill = billing(sandbox ? "am_sk_test_fixture" : "am_sk_live_fixture", "user");
    const legacyId = sandbox ? "disposabl_legacy_monthly" : "disposabl_monthly";
    const liteId = sandbox ? "disposabl_monthly" : "disposabl_lite";
    const requests = simulate();
    await expect(bill.checkout(legacyPlan.id, site)).rejects.toThrow("Unknown product");
    expect(requests).toHaveLength(0);
    await bill.checkout(plans[0].id, site);
    expect(requests.at(-1)?.data.plan_id).toBe(liteId);
    await bill.sync({ ...sale, product: legacyPlan });
    expect(requests.at(-1)?.data).toMatchObject({
      plan_id: legacyId,
      subscription_id: "apple_123",
      no_billing_changes: true,
    });
    const granted = simulate([{ ...active, id: "apple_123", plan_id: legacyId }]);
    expect(await bill.status({})).toMatchObject({ plan: legacyPlan.id, source: "apple" });
    await bill.check(topups[0]!.id);
    await expect(bill.check(plans[0].id)).rejects.toThrow("already have");
    await expect(bill.sync({ ...sale, order: "new", expires: expiry + 100 })).rejects.toThrow(
      "Another subscription",
    );
    expect(granted.some((r) => r.method.startsWith("billing."))).toBe(false);
    await bill.sync({ ...sale, product: legacyPlan, order: "renewal", expires: expiry + 100 });
    expect(granted.at(-1)?.data).toMatchObject({ plan_id: legacyId, subscription_id: "apple_renewal" });
  }
});

test("legacy subscriptions use the original Apple transaction or Play token digest across renewals", () => {
  const transaction = {
    productId: legacyPlan.id,
    bundleId: project.id,
    quantity: 1,
    environment: "Production",
    transactionId: "123",
    originalTransactionId: "45",
    inAppOwnershipType: "PURCHASED",
    expiresDate: expiry,
    type: "Auto-Renewable Subscription",
  };
  expect(applePurchase(transaction, "123", false)).toMatchObject({ account: "45", product: legacyPlan });
  for (const bad of [
    { originalTransactionId: "" },
    { inAppOwnershipType: "FAMILY_SHARED" },
    { productId: plans[0].id },
  ]) {
    expect(() => applePurchase({ ...transaction, ...bad }, "123", false)).toThrow();
  }
  const item = {
    productId: legacyPlan.id,
    latestSuccessfulOrderId: "GPA.test..2",
    expiryTime: new Date(expiry).toISOString(),
    offerDetails: { basePlanId: "monthly" },
  };
  const play = { subscriptionState: "SUBSCRIPTION_STATE_ACTIVE", lineItems: [item] };
  expect(googlePurchase(play, true, false, "digest")).toMatchObject({
    account: "digest",
    product: legacyPlan,
  });
  expect(() =>
    googlePurchase({ ...play, lineItems: [{ ...item, productId: plans[0].id }] }, true, false, "digest"),
  ).toThrow();
});
