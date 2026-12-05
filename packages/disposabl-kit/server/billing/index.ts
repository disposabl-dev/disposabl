import { Autumn, AutumnError, type GetCustomerResponse, type GetPlanResponse } from "autumn-js";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../../../backend/convex/_generated/dataModel";
import { internal } from "../../../backend/convex/_generated/api";
import { env, internalAction, type ActionCtx } from "../../../backend/convex/_generated/server";
import { siteOrigin } from "../authSettings";
import { platform } from "../platform";
import { billingDecision, billingPlans, billingPrices, minimumCredits, minimumTopupCents, validRequestId, validTopupCents } from "./policy";

const creditsFeature = "disposabl_credits";
const modeValidator = v.union(v.literal("off"), v.literal("test"), v.literal("live"));
type BillingMode = Infer<typeof modeValidator>;
const knownSubscriptions = new Set([billingPlans.lite, billingPlans.factory]);

export const checkoutOffer = v.union(v.literal("monthly"), v.literal("lite"), v.literal("factory"), v.literal("topup"));
export type BillingOffer = Infer<typeof checkoutOffer>;
export const checkoutArgs = {
  offer: checkoutOffer,
  requestId: v.string(),
  amountCents: v.optional(v.number()),
};
export const checkoutResult = v.object({ url: v.string() });

export const statusResult = v.object({
  mode: modeValidator,
  credits: v.union(v.number(), v.null()),
  monthlyActive: v.boolean(),
  planId: v.union(v.string(), v.null()),
  managedOnWeb: v.boolean(),
  currency: v.string(),
  monthlyAmount: v.number(),
  monthlyCredits: v.number(),
  topupAmount: v.number(),
  topupCredits: v.number(),
  factoryAmount: v.number(),
  factoryCredits: v.number(),
  minCredits: v.number(),
  decision: v.union(v.literal("ready"), v.literal("subscribe"), v.literal("topup"), v.literal("unavailable")),
  checkoutPending: v.boolean(),
});
type Status = Infer<typeof statusResult>;
const operation = v.union(v.literal("status"), v.literal("checkout"), v.literal("portal"));
const result = v.union(statusResult, checkoutResult);

export function billingMode(secretKey?: string): BillingMode {
  return secretKey?.startsWith("am_sk_test_") ? "test" : secretKey?.startsWith("am_sk_live_") ? "live" : "off";
}

export function billingAvailable() {
  return platform.payments && billingMode(env.AUTUMN_SECRET_KEY?.trim()) !== "off";
}

function billingProvider() {
  const secretKey = env.AUTUMN_SECRET_KEY?.trim();
  const mode = platform.payments ? billingMode(secretKey) : "off";
  return { mode, client: mode === "off" ? null : new Autumn({ secretKey }) } as const;
}

const customerKey = (userId: Id<"users">) => `exact-${userId}`;
const returnUrl = () => new URL("/dashboard/billing", siteOrigin()).href;

type BillingCustomer = Pick<GetCustomerResponse, "subscriptions" | "purchases" | "invoices" | "balances">;

export function accountStatus(mode: BillingMode, customer: BillingCustomer | null, signedIn: boolean, checkoutPending = false): Status {
  const subscriptions = customer?.subscriptions.filter(plan => knownSubscriptions.has(plan.planId)) ?? [];
  const active = subscriptions.find(plan => plan.status === "active");
  const latestInvoice = active && customer?.invoices
    ?.filter(invoice => invoice.planIds.includes(active.planId) && invoice.createdAt >= active.startedAt)
    .sort((left, right) => right.createdAt - left.createdAt)[0];
  const credits = signedIn && mode !== "off" ? customer?.balances[creditsFeature]?.remaining ?? 0 : null;
  return {
    ...billingPrices, mode,
    monthlyActive: Boolean(active),
    planId: active?.planId ?? null,
    managedOnWeb: latestInvoice?.processorType === "stripe",
    credits, minCredits: minimumCredits,
    decision: billingDecision(credits, Boolean(active)),
    checkoutPending,
  };
}

async function getCustomer(client: Autumn, userId: Id<"users">) {
  return client.customers.get({ customerId: customerKey(userId), expand: ["invoices"] })
    .catch(error => {
      if (error instanceof AutumnError && error.statusCode === 404) return null;
      throw new ConvexError("BILLING_UNAVAILABLE");
    });
}

export async function readBillingStatus(ctx: ActionCtx, userId: Id<"users">): Promise<Status> {
  const { client, mode } = billingProvider();
  const customer = client ? await getCustomer(client, userId) : null;
  const pending = client ? await reconcile(ctx, userId, customer, mode) : null;
  return accountStatus(mode, customer, true, Boolean(pending));
}

export function checkoutPlanMatches(plan: GetPlanResponse, offer: Exclude<BillingOffer, "monthly">, cents: number) {
  const [item] = plan.items;
  if (plan.id !== billingPlans[offer] || plan.active === false || plan.archived || plan.autoEnable || plan.freeTrial ||
      plan.items.length !== 1 || item?.featureId !== creditsFeature || item.unlimited) return false;
  if (offer === "topup") {
    const price = item.price;
    if (!plan.addOn || plan.price || !price || item.included !== 0 || item.expiry || price.tiers?.length ||
        price.billingMethod !== "prepaid" || price.interval !== "one_off" ||
        (item.reset && item.reset.interval !== "one_off")) return false;
    // The original fixed pack remains available until a per-credit plan is published.
    return (price.amount === 0.01 && price.billingUnits === 1) ||
      (cents === billingPrices.topupCredits && price.amount === billingPrices.topupAmount &&
        price.billingUnits === billingPrices.topupCredits);
  }
  const [amount, allowance] = offer === "lite"
    ? [billingPrices.monthlyAmount, billingPrices.monthlyCredits]
    : [billingPrices.factoryAmount, billingPrices.factoryCredits];
  return !plan.addOn && plan.price?.interval === "month" && plan.price.amount === amount &&
    item.included === allowance && item.reset?.interval === "month" && !item.price;
}

export function safeStripeUrl(raw: string, kind: "checkout" | "portal") {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConvexError("BILLING_UNAVAILABLE");
  }
  const hosts = kind === "checkout"
    ? ["checkout.stripe.com", "invoice.stripe.com", "pay.stripe.com"]
    : ["billing.stripe.com"];
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.includes(url.hostname)) {
    throw new ConvexError("BILLING_UNAVAILABLE");
  }
  return url;
}

async function reconcile(
  ctx: ActionCtx,
  userId: Id<"users">,
  customer: BillingCustomer | null,
  mode: BillingMode,
): Promise<Doc<"billingCheckouts"> | null> {
  const pending = await ctx.runQuery(internal.billing.persistence.pending, { userId });
  if (!pending) return null;
  const credited = pending.offer === "topup"
    ? customer?.purchases.some(purchase => purchase.planId === billingPlans.topup &&
      purchase.expiresAt === null && purchase.startedAt >= pending._creationTime)
    : customer?.subscriptions.some(plan => plan.planId === billingPlans[pending.offer] &&
      plan.status === "active" && plan.startedAt >= pending._creationTime);
  const isClosedInvoice = (id: string) => customer?.invoices?.some(invoice => invoice.stripeId === id &&
    invoice.processorType === "stripe" && ["void", "uncollectible"].includes(invoice.status));
  let closed = Boolean(credited || (pending.invoiceId && isClosedInvoice(pending.invoiceId)));
  const stripeKey = env.BILLING_STRIPE_READ_KEY?.trim();
  const session = pending.url && new URL(pending.url).pathname.match(/\b(cs_(?:test|live)_[a-zA-Z0-9]+)\b/)?.[1];
  if (!closed && session?.startsWith(`cs_${mode}_`) &&
      (stripeKey?.startsWith(`sk_${mode}_`) || stripeKey?.startsWith(`rk_${mode}_`))) {
    const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${session}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
      signal: AbortSignal.timeout(6000),
    }).catch(() => null);
    const checkout = response?.ok
      ? await (response.json() as Promise<{ status?: string; invoice?: string | null }>).catch(() => null)
      : null;
    // A paid Stripe session can settle before the Autumn grant becomes visible.
    closed = checkout?.status === "expired" || Boolean(checkout?.invoice && isClosedInvoice(checkout.invoice));
  }
  if (!closed) return pending;
  await ctx.runMutation(internal.billing.persistence.finish, { checkoutId: pending._id });
  return null;
}

export async function createCheckout(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: { offer: BillingOffer; amountCents?: number; requestId: string },
): Promise<Infer<typeof checkoutResult>> {
  const { client, mode } = billingProvider();
  const offer = args.offer === "monthly" ? "lite" : args.offer;
  const cents = args.amountCents ?? minimumTopupCents;
  if (!client) throw new ConvexError("BILLING_UNAVAILABLE");
  if (!validRequestId(args.requestId) || (offer === "topup" ? !validTopupCents(cents) : args.amountCents !== undefined)) {
    throw new ConvexError("INVALID_REQUEST");
  }
  const customer = await getCustomer(client, userId);
  const pending = await reconcile(ctx, userId, customer, mode);
  if (pending) {
    if (pending.offer === offer && pending.amountCents === cents && pending.url) return { url: pending.url };
    throw new ConvexError("BILLING_PENDING");
  }
  const lock = await ctx.runMutation(internal.billing.persistence.begin, {
    userId, offer, amountCents: cents, requestId: args.requestId,
  });
  if (lock === "pending") throw new ConvexError("BILLING_PENDING");
  if (lock === "closed") throw new ConvexError("BILLING_CHECKOUT_COMPLETE");

  let plan: GetPlanResponse;
  try {
    // Recheck after claiming the lock in case another request just confirmed payment.
    const [fresh, offerPlan] = await Promise.all([
      getCustomer(client, userId),
      client.plans.get({ planId: billingPlans[offer] }),
    ]);
    if (offer !== "topup" && fresh?.subscriptions.some(subscription =>
      knownSubscriptions.has(subscription.planId) && ["active", "scheduled"].includes(subscription.status))) {
      throw new ConvexError("BILLING_SUBSCRIPTION_EXISTS");
    }
    if (offer === "topup" && !accountStatus(mode, fresh, true).monthlyActive) throw new ConvexError("BILLING_SUBSCRIBE");
    if (offerPlan.env !== (mode === "test" ? "sandbox" : "live") || !checkoutPlanMatches(offerPlan, offer, cents)) {
      throw new ConvexError("BILLING_OFFER_UNAVAILABLE");
    }
    plan = offerPlan;
    if (!fresh) await client.customers.getOrCreate({ customerId: customerKey(userId) });
  } catch (error) {
    await ctx.runMutation(internal.billing.persistence.finish, { checkoutId: lock });
    if (error instanceof ConvexError) throw error;
    throw new ConvexError(error instanceof AutumnError && error.statusCode === 404
      ? "BILLING_OFFER_UNAVAILABLE" : "BILLING_UNAVAILABLE");
  }
  try {
    const checkout = await client.billing.attach({
      customerId: customerKey(userId), planId: plan.id, version: plan.version,
      ...(offer === "topup" ? { featureQuantities: [{ featureId: creditsFeature, quantity: cents, adjustable: false }] } : {}),
      redirectMode: "always",
      longLivedCheckout: false,
      enablePlan: "on_payment",
      successUrl: returnUrl(),
    }, { headers: { "Idempotency-Key": `disposabl:${lock}` } });
    if (!checkout.paymentUrl) throw new ConvexError("BILLING_PENDING");
    const url = safeStripeUrl(checkout.paymentUrl, "checkout");
    if (mode === "test" && /\/cs_live_/.test(url.pathname)) throw new ConvexError("BILLING_PENDING");
    await ctx.runMutation(internal.billing.persistence.setLink, {
      checkoutId: lock, url: url.href, invoiceId: checkout.invoice?.stripeId,
    });
    return { url: url.href };
  } catch (error) {
    // An ambiguous timeout stays pending. Only explicit rejection can release the attempt.
    if (error instanceof AutumnError && [400, 401, 403, 404, 422].includes(error.statusCode ?? 0)) {
      await ctx.runMutation(internal.billing.persistence.finish, { checkoutId: lock });
      throw new ConvexError("BILLING_OFFER_UNAVAILABLE");
    }
    throw new ConvexError("BILLING_PENDING");
  }
}

export const request = internalAction({
  args: {
    userId: v.union(v.id("users"), v.null()), operation,
    offer: v.optional(checkoutOffer), requestId: v.optional(v.string()), amountCents: v.optional(v.number()),
  },
  returns: result,
  handler: async (ctx, { userId, operation, offer, requestId, amountCents }): Promise<Infer<typeof result>> => {
    const { client, mode } = billingProvider();
    if (operation === "status") {
      return userId ? readBillingStatus(ctx, userId) : accountStatus(mode, null, false);
    }
    if (!client || !userId) throw new ConvexError("BILLING_UNAVAILABLE");
    if (operation === "portal") {
      const portal = await client.billing.openCustomerPortal({ customerId: customerKey(userId), returnUrl: returnUrl() });
      return { url: safeStripeUrl(portal.url, "portal").href };
    }
    if (!offer || !requestId) throw new ConvexError("INVALID_REQUEST");
    return createCheckout(ctx, userId, { offer, requestId, amountCents });
  },
});

export async function recordUsage(userId: Id<"users">, amount: number, endedAt: number, operationId: string) {
  const { client } = billingProvider();
  if (!client) return false;
  try {
    const result = await client.track({
      customerId: customerKey(userId), featureId: creditsFeature, value: amount,
      timestamp: endedAt, async: false, overageBehavior: "cap",
    }, { headers: { "Idempotency-Key": `disposabl:agent:${operationId}` } });
    return result.balance !== null;
  } catch (error) {
    return error instanceof AutumnError && error.statusCode === 409 &&
      error.body.includes('"duplicate_idempotency_key"');
  }
}
