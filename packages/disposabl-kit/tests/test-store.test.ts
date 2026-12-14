import { catalog } from "./catalog";
import { afterEach, expect, test } from "bun:test";
import { plans, topups } from "../payments";
import { billing } from "../server/payments/autumn";
import { storeReady, testStoreEnabled } from "../server/payments/config";

const sandbox = { AUTUMN_SECRET_KEY: "am_sk_test_fixture", STORE_TEST_MODE: "simulate" };
const live = { ...sandbox, AUTUMN_SECRET_KEY: "am_sk_live_fixture" };
const apple = { APP_STORE_KEY_ID: "id", APP_STORE_PRIVATE_KEY: "key", APP_STORE_ISSUER_ID: "issuer" };
const google = { GOOGLE_PLAY_SERVICE_ACCOUNT: "credentials" };
const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

test("test purchases require explicit sandbox opt-in and stop independently on each platform", () => {
  for (const store of ["apple", "google"] as const) {
    expect(testStoreEnabled({}, store)).toBe(false);
    expect(testStoreEnabled({ STORE_TEST_MODE: "simulate" }, store)).toBe(false);
    expect(testStoreEnabled({ AUTUMN_SECRET_KEY: sandbox.AUTUMN_SECRET_KEY }, store)).toBe(false);
    expect(testStoreEnabled(live, store)).toBe(false);
    expect(testStoreEnabled(sandbox, store)).toBe(true);
    expect(testStoreEnabled({ ...sandbox, ...apple, ...google }, store)).toBe(false);
    expect(storeReady({ ...sandbox, ...apple, ...google }, store)).toBe(true);
  }
  const partial = { ...sandbox, APP_STORE_KEY_ID: "id" };
  expect(storeReady(partial, "apple")).toBe(false);
  expect(testStoreEnabled(partial, "apple")).toBe(false);
  expect(testStoreEnabled({ ...sandbox, ...apple }, "google")).toBe(true);
  expect(testStoreEnabled({ ...sandbox, ...google }, "apple")).toBe(true);
});

const plan = {
  store: "test",
  order: "order1",
  product: plans[0],
  revoked: false,
  expires: Date.now() + 3600000,
} as const;

function requestsFor(id?: string) {
  const requests: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(input).endsWith("/plans.get")) return Response.json(catalog(body.plan_id));
    requests.push(body);
    const sub = { id, plan_id: "disposabl_monthly", status: "active", expires_at: plan.expires };
    return Response.json({ subscriptions: id ? [sub] : [], balances: {} });
  }) as typeof fetch;
  return requests;
}

test("the simulator cannot grant live credits or cancel a real store or web plan", async () => {
  const requests = requestsFor();
  const real = billing(live.AUTUMN_SECRET_KEY, "user");
  await expect(real.sync(plan)).rejects.toThrow("unavailable");
  await expect(real.endTestSubscription()).rejects.toThrow("unavailable");
  expect(requests).toHaveLength(0);
  const customer = billing(sandbox.AUTUMN_SECRET_KEY, "user");
  for (const id of ["google_1", "apple_2", "web-3", "test_other"]) {
    const checks = requestsFor(id);
    await expect(customer.sync(plan)).rejects.toThrow("Another subscription");
    if (id !== "test_other") await expect(customer.endTestSubscription()).rejects.toThrow("No test");
    expect(checks.every((body) => !body.no_billing_changes)).toBe(true);
  }
});

test("test subscriptions and top-ups use Autumn with billing disabled and stable order IDs", async () => {
  const customer = billing(sandbox.AUTUMN_SECRET_KEY, "user");
  const topup = { ...plan, order: "order2", product: topups[1]!, expires: undefined };
  const requests = requestsFor();
  await expect(customer.sync(topup)).rejects.toThrow("active subscription");
  await customer.sync(plan);
  expect(requests.at(-1)).toEqual({
    customer_id: "user",
    plan_id: "disposabl_monthly",
    subscription_id: "test_order1",
    no_billing_changes: true,
    ends_at: plan.expires,
  });
  const active = requestsFor("test_order1");
  expect(await customer.status({ ...sandbox, ...apple })).toMatchObject({
    source: "test",
    apple: true,
    google: false,
    testStores: ["google"],
  });
  await customer.sync(plan);
  expect(active.every((body) => !body.no_billing_changes)).toBe(true);
  await customer.sync(topup);
  expect(active.at(-1)).toMatchObject({
    customer_id: "user",
    subscription_id: "test_order2",
    no_billing_changes: true,
    feature_quantities: [{ feature_id: "disposabl_credits", quantity: 1000, adjustable: false }],
  });
  await customer.endTestSubscription();
  expect(active.at(-1)).toMatchObject({
    subscription_id: "test_order1",
    cancel_action: "cancel_immediately",
    no_billing_changes: true,
  });
});
