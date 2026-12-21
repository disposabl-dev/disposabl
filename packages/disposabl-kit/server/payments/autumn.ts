import { ConvexError } from "convex/values";
import {
  isSubscription,
  plans,
  productFor,
  subscriptions,
  type Product,
  type Store,
  type StoreProduct,
} from "../../payments";
import { storeReady, testStoreEnabled, type PaymentEnv, type Status } from "./config";

const feature = "disposabl_credits";

type Subscription = {
  id: string;
  plan_id: string;
  status: string;
  past_due: boolean;
  expires_at: number | null;
};

type CatalogPlan = {
  id: string;
  active: boolean;
  archived: boolean;
  add_on: boolean;
  price?: { amount: number; interval: string } | null;
  items: {
    feature_id: string;
    included: number;
    reset?: { interval: string };
    price?: { amount: number; interval: string; billing_units: number; billing_method: string } | null;
  }[];
};

type Customer = {
  subscriptions: Subscription[];
  balances: Record<string, { remaining: number }>;
};

export type VerifiedPurchase = {
  store: Store;
  account: string;
  legacyOwnership?: boolean;
  sandbox?: boolean;
  product: StoreProduct;
  order: string;
  expires?: number;
  revoked: boolean;
};

type TestPurchase = {
  store: "test";
  product: Product;
  order: string;
  expires?: number;
  revoked: boolean;
};

export function autumnPlanId(product: StoreProduct, sandbox: boolean) {
  if (!isSubscription(product)) return "disposabl_topup";
  if (product.id === "credits_500_monthly") {
    return sandbox ? "disposabl_legacy_monthly" : "disposabl_monthly";
  }
  return product.id;
}

const allKnownPlanIds = (sandbox: boolean) => {
  const ids = new Set<string>(subscriptions.map((plan) => autumnPlanId(plan, sandbox)));
  if (sandbox) ids.add("disposabl_monthly");
  return ids;
};

function selection(product: StoreProduct, sandbox: boolean) {
  const plan_id = autumnPlanId(product, sandbox);
  return isSubscription(product)
    ? { plan_id }
    : { plan_id, feature_quantities: [{ feature_id: feature, quantity: product.credits }] };
}

function source(sub: Subscription): Status["source"] {
  if (sub.id.startsWith("apple_")) return "apple";
  if (sub.id.startsWith("google_")) return "google";
  if (sub.id.startsWith("test_")) return "test";
  return "web";
}

function active(state: Customer, sandbox: boolean) {
  const known = allKnownPlanIds(sandbox);
  return state.subscriptions.find(
    (sub) =>
      known.has(sub.plan_id) &&
      sub.status === "active" &&
      !sub.past_due &&
      (sub.expires_at === null || sub.expires_at > Date.now()),
  );
}

function planIdForSub(sub: Subscription | undefined, sandbox: boolean): string | null {
  if (!sub) return null;
  const direct = subscriptions.find((plan) => autumnPlanId(plan, sandbox) === sub.plan_id);
  if (direct) return direct.id;
  if (sandbox && sub.plan_id === "disposabl_monthly") return plans[0].id;
  return null;
}

function url(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("https://")) {
    throw new ConvexError("Checkout is unavailable.");
  }
  return value;
}

function planMatchesProduct(plan: CatalogPlan, product: StoreProduct, expectedId: string): boolean {
  const credits = plan.items[0];
  const price = credits?.price;
  const matches = isSubscription(product)
    ? !plan.add_on &&
      plan.price?.amount === product.dollars &&
      plan.price?.interval === "month" &&
      plan.items.length === 1 &&
      credits?.feature_id === feature &&
      credits.included === product.credits &&
      credits.reset?.interval === "month" &&
      !price
    : plan.add_on &&
      !plan.price &&
      plan.items.length === 1 &&
      credits?.feature_id === feature &&
      credits.included === 0 &&
      credits.reset?.interval === "one_off" &&
      price?.billing_method === "prepaid" &&
      price.interval === "one_off" &&
      price.billing_units > 0 &&
      product.credits % price.billing_units === 0 &&
      (product.credits / price.billing_units) * price.amount === product.dollars;
  return plan.id === expectedId && plan.active && !plan.archived && matches;
}

export function billing(secretKey: string, customer_id: string) {
  const sandbox = secretKey.startsWith("am_sk_test_");

  async function call<T>(endpoint: string, body: Record<string, unknown>, includeCustomer = true) {
    const response = await fetch("https://api.useautumn.com/v1/" + endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + secretKey,
        "Content-Type": "application/json",
        "x-api-version": "2.6.0",
      },
      body: JSON.stringify(includeCustomer ? { customer_id, ...body } : body),
      redirect: "error",
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new ConvexError(
        typeof error?.message === "string" && error.message
          ? error.message
          : "Billing service unavailable.",
      );
    }
    return (await response.json()) as T;
  }

  const customer = () => call<Customer>("customers.get_or_create", {});

  async function resolveCatalogPlanId(product: StoreProduct): Promise<string> {
    const primaryId = autumnPlanId(product, sandbox);
    const candidates =
      sandbox && product.id === "credits_500_monthly"
        ? [primaryId, "disposabl_monthly"]
        : [primaryId];
    for (const candidateId of candidates) {
      try {
        const plan = await call<CatalogPlan>("plans.get", { plan_id: candidateId }, false);
        if (planMatchesProduct(plan, product, candidateId)) return candidateId;
      } catch {
        // Try next candidate in sandbox.
      }
    }
    throw new ConvexError("Autumn pricing or credits do not match this offer.");
  }

  async function check(id: string, targetSource?: Status["source"]) {
    const product = productFor(id);
    if (!product) throw new ConvexError("Unknown product.");
    const subscription = active(await customer(), sandbox);
    const plan_id = await resolveCatalogPlanId(product);
    if (isSubscription(product) && subscription) {
      const currentSource = source(subscription);
      if (targetSource && currentSource !== targetSource) {
        throw new ConvexError("Manage your active plan in its original store.");
      }
      if (subscription.plan_id === plan_id) {
        throw new ConvexError("You already have this plan.");
      }
    }
    return { product, plan_id };
  }

  return {
    check: async (id: string, targetSource?: Status["source"]) => (await check(id, targetSource)).product,
    async status(env: PaymentEnv): Promise<Status> {
      const state = await customer();
      const sub = active(state, sandbox);
      return {
        credits: state.balances[feature]?.remaining ?? 0,
        plan: planIdForSub(sub, sandbox),
        source: sub ? source(sub) : null,
        sandbox,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
        testStores: (["apple", "google"] as const).filter((store) => sandbox && testStoreEnabled(env, store)),
      };
    },
    async checkCredits(requiredBalance = 1): Promise<{ allowed: boolean; balance: number }> {
      const state = await customer();
      const balance = state.balances[feature]?.remaining ?? 0;
      return { allowed: balance >= requiredBalance, balance };
    },
    async trackCredits(value: number, idempotencyKey?: string): Promise<void> {
      const amount = Math.floor(value);
      if (!Number.isFinite(amount) || amount <= 0) return;
      await call("track", {
        feature_id: feature,
        value: amount,
        ...(idempotencyKey && { idempotency_key: idempotencyKey }),
      });
    },
    async checkout(id: string, site: string) {
      const { product, plan_id } = await check(id, "web");
      const base = isSubscription(product)
        ? { plan_id }
        : { plan_id, feature_quantities: [{ feature_id: feature, quantity: product.credits }] };
      const result = await call<{ payment_url: string }>("billing.attach", {
        ...base,
        redirect_mode: "always",
        enable_plan: "on_payment",
        success_url: new URL("/?billing=success", site).href,
      });
      return url(result.payment_url);
    },
    async portal(site: string) {
      const sub = active(await customer(), sandbox);
      if (!sub || source(sub) !== "web") throw new ConvexError("Manage this plan in its store.");
      return url((await call<{ url: string }>("billing.open_customer_portal", { return_url: site })).url);
    },
    async endTestSubscription() {
      if (!sandbox) throw new ConvexError("Test purchases are unavailable.");
      const sub = active(await customer(), sandbox);
      if (!sub || source(sub) !== "test") throw new ConvexError("No test subscription.");
      await call("billing.update", {
        plan_id: sub.plan_id,
        subscription_id: sub.id,
        no_billing_changes: true,
        cancel_action: "cancel_immediately",
      });
    },
    async sync(purchase: VerifiedPurchase | TestPurchase) {
      const { store, product, order, expires, revoked } = purchase;
      if (store === "test" && !sandbox) throw new ConvexError("Test purchases are unavailable.");
      // One deterministic ID per paid period / consumable. Autumn enforces its
      // uniqueness even if a notification races a restore or the original sale.
      // Prefix sandbox transactions separately so TestFlight/App Review IDs never collide with live orders.
      const subscription_id =
        store !== "test" && purchase.sandbox ? `${store}_sandbox_${order}` : `${store}_${order}`;
      const params = { subscription_id, no_billing_changes: true };
      const state = await customer();
      const existing = state.subscriptions.find((sub) => sub.id === subscription_id);
      if (revoked || (expires !== undefined && expires <= Date.now())) {
        if (existing || !isSubscription(product)) {
          await call("billing.update", {
            ...params,
            plan_id: existing?.plan_id ?? selection(product, sandbox).plan_id,
            cancel_action: "cancel_immediately",
          });
        }
        return;
      }
      if (existing) return;
      const sub = active(state, sandbox);
      if (isSubscription(product)) {
        if (!expires) throw new ConvexError("Invalid subscription.");
        if (sub) {
          if (source(sub) !== store) {
            throw new ConvexError("Another subscription is active.");
          }
          const plan_id = await resolveCatalogPlanId(product);
          if (sub.plan_id === plan_id && sub.expires_at && sub.expires_at >= expires) return;
        }
      }
      const plan_id = await resolveCatalogPlanId(product);
      if (isSubscription(product) && sub) {
        // A renewal or same-store plan upgrade can arrive before Autumn expires the previous period.
        await call("billing.update", {
          ...params,
          plan_id: sub.plan_id,
          subscription_id: sub.id,
          cancel_action: "cancel_immediately",
        });
      }
      const attach = isSubscription(product)
        ? { plan_id }
        : { plan_id, feature_quantities: [{ feature_id: feature, quantity: product.credits }] };
      await call("billing.attach", { ...params, ...attach, ends_at: expires });
    },
  };
}
