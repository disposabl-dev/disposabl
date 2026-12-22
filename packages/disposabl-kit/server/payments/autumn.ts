import { AutumnCore } from "autumn-js/core";
import { billingAttach } from "autumn-js/funcs/billing-attach";
import { billingOpenCustomerPortal } from "autumn-js/funcs/billing-open-customer-portal";
import { billingUpdate } from "autumn-js/funcs/billing-update";
import { check as autumnCheck } from "autumn-js/funcs/check";
import { customersGetOrCreate } from "autumn-js/funcs/customers-get-or-create";
import { plansGet } from "autumn-js/funcs/plans-get";
import { track as autumnTrack } from "autumn-js/funcs/track";
import { ConvexError } from "convex/values";

type CatalogPlan = {
  id: string;
  active?: boolean;
  archived?: boolean;
  addOn?: boolean;
  price?: { amount?: number; interval?: string } | null;
  items: Array<{
    featureId: string;
    included: number;
    reset?: { interval?: string } | null;
    price?: { amount?: number; interval?: string; billingUnits: number; billingMethod: string } | null;
  }>;
};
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

export const CREDIT_FEATURE = "disposabl_credits";
const API_VERSION = "2.6.0";

type AutumnSubscription = {
  id: string;
  planId: string;
  status: string;
  pastDue: boolean;
  expiresAt: number | null;
};

type AutumnCustomer = {
  subscriptions: AutumnSubscription[];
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

export type TrackOptions = {
  idempotencyKey?: string;
  properties?: Record<string, unknown>;
  /** Allow balance check/deduct without async queue so callers get the updated balance immediately. */
  async?: boolean;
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

function source(sub: AutumnSubscription): Status["source"] {
  if (sub.id.startsWith("apple_")) return "apple";
  if (sub.id.startsWith("google_")) return "google";
  if (sub.id.startsWith("test_")) return "test";
  return "web";
}

function active(state: AutumnCustomer, sandbox: boolean) {
  const known = allKnownPlanIds(sandbox);
  return state.subscriptions.find(
    (sub) =>
      known.has(sub.planId) &&
      sub.status === "active" &&
      !sub.pastDue &&
      (sub.expiresAt === null || sub.expiresAt > Date.now()),
  );
}

function planIdForSub(sub: AutumnSubscription | undefined, sandbox: boolean): string | null {
  if (!sub) return null;
  const direct = subscriptions.find((plan) => autumnPlanId(plan, sandbox) === sub.planId);
  if (direct) return direct.id;
  if (sandbox && sub.planId === "disposabl_monthly") return plans[0].id;
  return null;
}

function url(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("https://")) {
    throw new ConvexError("Checkout is unavailable.");
  }
  return value;
}

function errorText(err: unknown): string {
  if (err && typeof err === "object") {
    const body = "body" in err ? (err as { body?: unknown }).body : undefined;
    if (typeof body === "string" && body) {
      try {
        const parsed = JSON.parse(body) as { message?: unknown };
        if (typeof parsed.message === "string" && parsed.message) return parsed.message;
      } catch {
        // Fallback below.
      }
    }
    if ("message" in err && typeof (err as { message?: unknown }).message === "string") {
      const msg = (err as { message: string }).message;
      if (msg) return msg;
    }
  }
  return "Billing service unavailable.";
}

function isDuplicateIdempotencyError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "statusCode" in err ? Number((err as { statusCode?: unknown }).statusCode) : NaN;
  const rawBody = "body" in err ? (err as { body?: unknown }).body : undefined;
  const body = typeof rawBody === "string" ? rawBody : "";
  const rawMsg = "message" in err ? (err as { message?: unknown }).message : undefined;
  const msg = typeof rawMsg === "string" ? rawMsg : "";
  return status === 409 || /duplicate_idempotency_key/i.test(body) || /duplicate_idempotency_key/i.test(msg);
}

function unwrap<T>(res: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (res.ok) return res.value;
  throw new ConvexError(errorText(res.error));
}

function planMatchesProduct(plan: CatalogPlan, product: StoreProduct, expectedId: string): boolean {
  const credits = plan.items[0];
  const price = credits?.price;
  const matches = isSubscription(product)
    ? !plan.addOn &&
      plan.price?.amount === product.dollars &&
      plan.price?.interval === "month" &&
      plan.items.length === 1 &&
      credits?.featureId === CREDIT_FEATURE &&
      credits.included === product.credits &&
      credits.reset?.interval === "month" &&
      !price
    : plan.addOn &&
      !plan.price &&
      plan.items.length === 1 &&
      credits?.featureId === CREDIT_FEATURE &&
      credits.included === 0 &&
      credits.reset?.interval === "one_off" &&
      price?.billingMethod === "prepaid" &&
      price.interval === "one_off" &&
      price.billingUnits > 0 &&
      price.amount !== undefined &&
      product.credits % price.billingUnits === 0 &&
      (product.credits / price.billingUnits) * price.amount === product.dollars;
  return plan.id === expectedId && Boolean(plan.active) && !plan.archived && Boolean(matches);
}

export function billing(secretKey: string, customerId: string) {
  const sandbox = secretKey.startsWith("am_sk_test_");
  const client = new AutumnCore({ secretKey, xApiVersion: API_VERSION });

  const customer = async (): Promise<AutumnCustomer> => {
    const res = unwrap(await customersGetOrCreate(client, { customerId }));
    return {
      subscriptions: (res.subscriptions ?? []).map((s) => ({
        id: s.id,
        planId: s.planId,
        status: s.status,
        pastDue: Boolean(s.pastDue),
        expiresAt: typeof s.expiresAt === "number" ? s.expiresAt : null,
      })),
      balances: Object.fromEntries(
        Object.entries(res.balances ?? {}).map(([k, v]) => [k, { remaining: v?.remaining ?? 0 }]),
      ),
    };
  };

  async function resolveCatalogPlanId(product: StoreProduct): Promise<string> {
    const primaryId = autumnPlanId(product, sandbox);
    const candidates =
      sandbox && product.id === "credits_500_monthly"
        ? [primaryId, "disposabl_monthly"]
        : [primaryId];
    for (const candidateId of candidates) {
      const res = await plansGet(client, { planId: candidateId });
      if (res.ok && planMatchesProduct(res.value, product, candidateId)) return candidateId;
    }
    throw new ConvexError("Autumn pricing or credits do not match this offer.");
  }

  async function checkProduct(id: string, targetSource?: Status["source"]) {
    const product = productFor(id);
    if (!product) throw new ConvexError("Unknown product.");
    const subscription = active(await customer(), sandbox);
    const planId = await resolveCatalogPlanId(product);
    if (isSubscription(product) && subscription) {
      const currentSource = source(subscription);
      if (targetSource && currentSource !== targetSource) {
        throw new ConvexError("Manage your active plan in its original store.");
      }
      if (subscription.planId === planId) {
        throw new ConvexError("You already have this plan.");
      }
    }
    return { product, planId };
  }

  return {
    check: async (id: string, targetSource?: Status["source"]) => (await checkProduct(id, targetSource)).product,
    async status(env: PaymentEnv): Promise<Status> {
      const state = await customer();
      const sub = active(state, sandbox);
      return {
        credits: state.balances[CREDIT_FEATURE]?.remaining ?? 0,
        plan: planIdForSub(sub, sandbox),
        source: sub ? source(sub) : null,
        sandbox,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
        testStores: (["apple", "google"] as const).filter((store) => sandbox && testStoreEnabled(env, store)),
      };
    },
    async checkCredits(requiredBalance = 1): Promise<{ allowed: boolean; balance: number }> {
      const res = await autumnCheck(client, {
        customerId,
        featureId: CREDIT_FEATURE,
        requiredBalance: Math.max(1, requiredBalance),
      });
      if (!res.ok) {
        // Fallback to get_or_create when a brand-new user hasn't been provisioned in Autumn yet.
        const state = await customer();
        const balance = state.balances[CREDIT_FEATURE]?.remaining ?? 0;
        return { allowed: balance >= requiredBalance, balance };
      }
      const balance = res.value.balance?.remaining ?? 0;
      return { allowed: Boolean(res.value.allowed), balance };
    },
    async trackCredits(
      value: number,
      optsOrIdempotencyKey?: string | TrackOptions,
    ): Promise<{ balance: number | null; duplicate: boolean }> {
      const amount = Math.floor(value);
      if (!Number.isFinite(amount) || amount <= 0) return { balance: null, duplicate: false };
      const opts: TrackOptions =
        typeof optsOrIdempotencyKey === "string"
          ? { idempotencyKey: optsOrIdempotencyKey }
          : (optsOrIdempotencyKey ?? {});
      const res = await autumnTrack(client, {
        customerId,
        featureId: CREDIT_FEATURE,
        value: amount,
        overageBehavior: "cap",
        async: opts.async ?? false,
        ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
        ...(opts.properties ? { properties: opts.properties } : {}),
      });
      if (!res.ok) {
        if (isDuplicateIdempotencyError(res.error)) return { balance: null, duplicate: true };
        throw new ConvexError(errorText(res.error));
      }
      return { balance: res.value.balance?.remaining ?? null, duplicate: false };
    },
    async checkout(id: string, site: string) {
      const { product, planId } = await checkProduct(id, "web");
      const result = unwrap(
        await billingAttach(client, {
          customerId,
          planId,
          ...(isSubscription(product)
            ? {}
            : { featureQuantities: [{ featureId: CREDIT_FEATURE, quantity: product.credits }] }),
          redirectMode: "always",
          enablePlan: "on_payment",
          successUrl: new URL("/?billing=success", site).href,
        }),
      );
      return url(result.paymentUrl);
    },
    async portal(site: string) {
      const sub = active(await customer(), sandbox);
      if (!sub || source(sub) !== "web") throw new ConvexError("Manage this plan in its store.");
      const result = unwrap(
        await billingOpenCustomerPortal(client, { customerId, returnUrl: site }),
      );
      return url(result.url);
    },
    async endTestSubscription() {
      if (!sandbox) throw new ConvexError("Test purchases are unavailable.");
      const sub = active(await customer(), sandbox);
      if (!sub || source(sub) !== "test") throw new ConvexError("No test subscription.");
      unwrap(
        await billingUpdate(client, {
          customerId,
          planId: sub.planId,
          subscriptionId: sub.id,
          noBillingChanges: true,
          cancelAction: "cancel_immediately",
        }),
      );
    },
    async sync(purchase: VerifiedPurchase | TestPurchase) {
      const { store, product, order, expires, revoked } = purchase;
      if (store === "test" && !sandbox) throw new ConvexError("Test purchases are unavailable.");
      const subscriptionId =
        store !== "test" && purchase.sandbox ? `${store}_sandbox_${order}` : `${store}_${order}`;
      const state = await customer();
      const existing = state.subscriptions.find((sub) => sub.id === subscriptionId);
      if (revoked || (expires !== undefined && expires <= Date.now())) {
        if (existing || !isSubscription(product)) {
          unwrap(
            await billingUpdate(client, {
              customerId,
              subscriptionId,
              noBillingChanges: true,
              planId: existing?.planId ?? autumnPlanId(product, sandbox),
              cancelAction: "cancel_immediately",
            }),
          );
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
          const planId = await resolveCatalogPlanId(product);
          if (sub.planId === planId && sub.expiresAt && sub.expiresAt >= expires) return;
        }
      }
      const planId = await resolveCatalogPlanId(product);
      if (isSubscription(product) && sub) {
        unwrap(
          await billingUpdate(client, {
            customerId,
            noBillingChanges: true,
            planId: sub.planId,
            subscriptionId: sub.id,
            cancelAction: "cancel_immediately",
          }),
        );
      }
      unwrap(
        await billingAttach(client, {
          customerId,
          subscriptionId,
          noBillingChanges: true,
          planId,
          ...(isSubscription(product)
            ? {}
            : { featureQuantities: [{ featureId: CREDIT_FEATURE, quantity: product.credits }] }),
          ...(expires !== undefined ? { endsAt: expires } : {}),
        }),
      );
    },
  };
}
