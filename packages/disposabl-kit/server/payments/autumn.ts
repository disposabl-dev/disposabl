import { ConvexError } from "convex/values";
import {
  legacyPlan,
  plans,
  subscriptions,
  productFor,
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
  revoked: false;
};

// The original Autumn catalogs use the same ID for two different grants.
// Never change either plan in place or sell the grandfathered allowance.
export function autumnPlanId(product: (typeof subscriptions)[number], sandbox: boolean) {
  if (product.id === legacyPlan.id) return sandbox ? "disposabl_legacy_monthly" : "disposabl_monthly";
  if (sandbox && product.id === plans[0].id) return "disposabl_monthly";
  return product.id;
}

function selection(product: StoreProduct, sandbox: boolean) {
  return "name" in product
    ? { plan_id: autumnPlanId(product, sandbox) }
    : {
        plan_id: "disposabl_topup",
        feature_quantities: [{ feature_id: feature, quantity: product.credits, adjustable: false }],
      };
}

function source(sub: Subscription) {
  if (sub.id?.startsWith("test_")) return "test";
  if (sub.id?.startsWith("apple_")) return "apple";
  if (sub.id?.startsWith("google_")) return "google";
  return "web";
}

function active(customer: Customer, sandbox: boolean) {
  return customer.subscriptions.find(
    (sub) =>
      subscriptions.some((plan) => autumnPlanId(plan, sandbox) === sub.plan_id) &&
      sub.status === "active" &&
      !sub.past_due &&
      (!sub.expires_at || sub.expires_at > Date.now()),
  );
}

function url(value: string | undefined) {
  if (!value?.startsWith("https://")) throw new ConvexError("Checkout unavailable.");
  return { url: value };
}

export function billing(key: string, customerId: string) {
  const sandbox = key.startsWith("am_sk_test_");
  async function call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const response = await fetch("https://api.useautumn.com/v1/" + method, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
        "x-api-version": "2.6.0",
      },
      body: JSON.stringify(method === "plans.get" ? args : { customer_id: customerId, ...args }),
    });
    const result = await response.json();
    if (response.ok) return result;

    // Notifications and foreground purchases can race. Only accept a conflict
    // for this exact order, never an unrelated customer's active plan.
    if (args.no_billing_changes && args.subscription_id) {
      if (response.status === 404 && result.code === "cus_product_not_found" && args.cancel_action)
        return result;
      if (response.status === 409 && result.code === "duplicate_subscription_id") return result;
      if (response.status === 409 && result.code === "plan_already_attached") {
        const state = await customer();
        if (state.subscriptions.some((sub) => sub.id === args.subscription_id)) return result;
      }
    }
    throw new ConvexError("Autumn billing is unavailable. Please try again.");
  }

  const customer = (): Promise<Customer> => call<Customer>("customers.get_or_create");

  // Older Disposabl catalogs reuse the Lite ID for 750 credits. Verify the
  // active offer before accepting money or replacing a paid subscription.
  async function checkCatalog(product: StoreProduct) {
    const { plan_id } = selection(product, sandbox);
    const plan = await call<CatalogPlan>("plans.get", { plan_id });
    const credits = plan.items?.find((item) => item.feature_id === feature);
    const price = credits?.price;
    const matches =
      "name" in product
        ? !plan.add_on &&
          plan.price?.amount === product.dollars &&
          plan.price.interval === "month" &&
          credits?.included === product.credits &&
          credits.reset?.interval === "month" &&
          !price
        : plan.add_on &&
          !plan.price &&
          credits?.included === 0 &&
          credits.reset?.interval === "one_off" &&
          price?.billing_method === "prepaid" &&
          price.interval === "one_off" &&
          price.billing_units > 0 &&
          product.credits % price.billing_units === 0 &&
          (product.credits / price.billing_units) * price.amount === product.dollars;
    if (plan.id !== plan_id || !plan.active || plan.archived || !matches) {
      throw new ConvexError("Autumn pricing or credits do not match this offer.");
    }
  }

  async function check(id: string) {
    const product = productFor(id);
    if (!product) throw new ConvexError("Unknown product.");
    const subscription = active(await customer(), sandbox);
    if ("name" in product) {
      if (subscription) throw new ConvexError("You already have a subscription.");
    } else if (!subscription) {
      throw new ConvexError("An active subscription is required to top up.");
    }
    await checkCatalog(product);
    return product;
  }

  return {
    check,
    async status(env: PaymentEnv): Promise<Status> {
      const state = await customer();
      const sub = active(state, sandbox);
      return {
        credits: state.balances[feature]?.remaining ?? 0,
        plan: subscriptions.find((plan) => autumnPlanId(plan, sandbox) === sub?.plan_id)?.id ?? null,
        source: sub ? source(sub) : null,
        sandbox,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
        testStores: (["apple", "google"] as const).filter((store) => sandbox && testStoreEnabled(env, store)),
      };
    },
    async checkout(id: string, site: string) {
      const product = await check(id);
      const result = await call<{ payment_url: string }>("billing.attach", {
        ...selection(product, sandbox),
        redirect_mode: "always",
        enable_plan: "on_payment",
        success_url: new URL("/sign-in", site).href,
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
      const subscription_id = store + "_" + order;
      const params = { subscription_id, no_billing_changes: true };
      const state = await customer();
      const existing = state.subscriptions.find((sub) => sub.id === subscription_id);
      if (revoked || (expires !== undefined && expires <= Date.now())) {
        if (existing || !("name" in product)) {
          await call("billing.update", {
            ...params,
            plan_id: selection(product, sandbox).plan_id,
            cancel_action: "cancel_immediately",
          });
        }
        return;
      }
      if (existing) return;
      const sub = active(state, sandbox);
      if ("name" in product) {
        if (!expires) throw new ConvexError("Invalid subscription.");
        if (sub) {
          if (
            store === "test" ||
            source(sub) !== store ||
            (sub.plan_id === autumnPlanId(legacyPlan, sandbox)) !== (product.id === legacyPlan.id)
          )
            throw new ConvexError("Another subscription is active.");
          if (sub.expires_at && sub.expires_at >= expires) return;
        }
      } else if (!sub) {
        throw new ConvexError("An active subscription is required to top up.");
      }
      await checkCatalog(product);
      if ("name" in product && sub) {
        // A renewal can arrive before Autumn expires the previous period.
        await call("billing.update", {
          ...params,
          plan_id: sub.plan_id,
          subscription_id: sub.id,
          cancel_action: "cancel_immediately",
        });
      }
      await call("billing.attach", { ...params, ...selection(product, sandbox), ends_at: expires });
    },
  };
}
