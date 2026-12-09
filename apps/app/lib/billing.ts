import type { FunctionReference } from 'convex/server'

// Billing client library (S10, no UI). Pure TS, DOM-free: the only
// platform global touched is `crypto`, reached through a guarded
// `globalThis` lookup so this module imports cleanly under `one test`
// on every platform. Screen slices (pricing/onboarding/settings) consume
// the refs and helpers below; they must not re-implement any of this.
//
// Model ported from Exact (disposabl): Autumn over Stripe hosted
// checkout, no webhooks, no native IAP. Local $0 · Lite $5/mo 500cr ·
// Factory $99/mo 10,000cr · top-up >= $5 at 1 cent = 1 credit, never
// expires. Gate: credits > 10 -> ready; <= 10 -> topup if subscribed,
// else subscribe (Exact server/billing/policy.ts:1,10-14).
// Backend billing does not exist in One yet: these refs compile now and
// the UI degrades to the `off`/`unavailable` state until it lands.

export type BillingMode = 'off' | 'test' | 'live'
export type BillingDecision = 'ready' | 'subscribe' | 'topup' | 'unavailable'
export type PlanId = 'lite' | 'factory'
export type BillingOffer =
  | { kind: 'plan'; plan: PlanId }
  | { kind: 'topup'; amountCents: number }

/** Client view of billing status, with planId canonicalized (see below). */
export type BillingStatus = {
  mode: BillingMode
  decision: BillingDecision
  credits: number | null
  monthlyActive: boolean
  planId: PlanId | null
  managedOnWeb: boolean
  checkoutPending: boolean
}

/** Signed-out / billing-off skeleton: no plan, nothing purchasable. */
export const FREE_STATUS: BillingStatus = {
  mode: 'off',
  decision: 'unavailable',
  credits: null,
  monthlyActive: false,
  planId: null,
  managedOnWeb: false,
  checkoutPending: false,
}

/**
 * Raw server shape returned by `billing:status` before normalization.
 * `planId` is the provider-side id (`disposabl_monthly` /
 * `disposabl_factory`); `decision` is optional because normalizeStatus
 * recomputes it from credits/subscription when missing or invalid.
 */
export type RawBillingStatus = {
  mode: BillingMode
  credits: number | null
  monthlyActive: boolean
  planId: string | null
  managedOnWeb: boolean
  checkoutPending: boolean
  decision?: BillingDecision
}

// --- Plan catalog (Exact server/billing/policy.ts:3-8) -------------------

export const PLANS: Record<
  PlanId,
  { planId: string; priceCents: number; credits: number; label: string }
> = {
  lite: { planId: 'disposabl_monthly', priceCents: 500, credits: 500, label: 'Lite' },
  factory: { planId: 'disposabl_factory', priceCents: 9900, credits: 10_000, label: 'Factory' },
}

export const TOPUP = {
  minCents: 500,
  packs: [500, 2000, 5000, 10000, 20000],
  centsPerCredit: 1,
} as const

/** Credits at or below this are not "ready" (Exact policy.ts:1). */
export const MINIMUM_CREDITS = 10

// --- Pure policy logic ---------------------------------------------------

/**
 * Exact billingDecision (policy.ts:10-14): null/non-finite credits ->
 * unavailable; >10 -> ready (even unsubscribed, e.g. leftover top-up
 * credits); <=10 -> topup when subscribed, else subscribe. Exactly 10
 * is NOT ready.
 */
export function decisionFor(credits: number | null, monthlyActive: boolean): BillingDecision {
  if (credits === null || !Number.isFinite(credits)) return 'unavailable'
  if (credits > MINIMUM_CREDITS) return 'ready'
  return monthlyActive ? 'topup' : 'subscribe'
}

/**
 * Canonicalize a provider plan id to the client PlanId.
 * Deliberate deviation from Exact: pricing.contract's
 * `activePricingPlan` maps any non-factory id to "lite" and app.contract's
 * `subPlanLabel` maps unknown ids to "Pro" — both silently invent a plan.
 * Here unknown ids (including future/provider-renamed plans) yield null
 * so the UI can show a neutral state instead of a wrong plan name.
 */
export function canonicalPlanId(raw: string | null | undefined): PlanId | null {
  if (raw === 'factory' || raw === 'disposabl_factory') return 'factory'
  if (raw === 'lite' || raw === 'disposabl_monthly') return 'lite'
  return null
}

/** Top-up validity (Exact policy.ts:20-22): safe integer cents, >= $5. */
export function isValidTopupCents(n: number): boolean {
  return Number.isSafeInteger(n) && n >= TOPUP.minCents
}

/** `$5` / `$99` for whole dollars, else 2dp (`$5.50`, `$0.05`). No grouping. */
export function formatMoney(cents: number): string {
  const safe = Number.isFinite(cents) ? cents : 0
  const sign = safe < 0 ? '-' : ''
  const abs = Math.abs(safe)
  if (abs % 100 === 0) return `${sign}$${abs / 100}`
  return `${sign}$${(abs / 100).toFixed(2)}`
}

// --- URL safety (Exact server/billing/index.ts:89-97 safeStripeUrl) ------

const CHECKOUT_HOSTS = ['checkout.stripe.com', 'invoice.stripe.com', 'pay.stripe.com']
const PORTAL_HOSTS = ['billing.stripe.com']

/**
 * Only https Stripe-hosted billing URLs may be opened by the UI:
 * https only, no embedded credentials, no non-default port (an explicit
 * `:443` is normalized away by URL and passes). Checkout and portal
 * hosts are not interchangeable.
 */
export function isAllowedBillingUrl(url: string, kind: 'checkout' | 'portal'): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password || parsed.port) return false
  const hosts = kind === 'checkout' ? CHECKOUT_HOSTS : PORTAL_HOSTS
  return hosts.includes(parsed.hostname)
}

// --- CTA state machine (Exact pricing.contract startPlan :66-76, :97-98) -

export type BillingCtaAction = 'sign-in' | 'checkout' | 'portal' | 'current' | 'disabled'
export type BillingCta = { label: string; action: BillingCtaAction }

/**
 * What a plan/topup CTA shows and does, mirroring Exact's pricing
 * `startPlan`: signed-out -> sign-in (caller handles auth); active and
 * web-managed -> customer portal; active on this plan but not
 * web-managed -> "current" (not pressable); inactive with payments
 * enabled in test/live mode -> checkout. Exact's en.json copy is
 * "Continue with Lite/Factory" and "Manage web billing"; the labels here
 * follow the S10 spec wording ("Subscribe to …", "Manage billing").
 * Deviation: active on the *other* plan but not web-managed returns a
 * disabled Manage CTA — Exact rendered the label enabled but the press
 * no-opped (pricing.contract:69-73,98).
 */
export function ctaFor(
  status: BillingStatus,
  offer: BillingOffer,
  signedIn: boolean,
  paymentsEnabled = true,
): BillingCta {
  const billingEnabled =
    paymentsEnabled && (status.mode === 'test' || status.mode === 'live')

  if (offer.kind === 'topup') {
    if (!signedIn) return { label: 'Top up credits', action: 'sign-in' }
    // Server requires an active subscription for top-ups (else
    // BILLING_SUBSCRIBE); Exact's pricing band shows no button otherwise.
    if (status.monthlyActive && billingEnabled) return { label: 'Add credits', action: 'checkout' }
    return { label: 'Top up credits', action: 'disabled' }
  }

  const subscribeLabel = `Subscribe to ${PLANS[offer.plan].label}`
  const manageLabel = 'Manage billing'

  if (!signedIn) return { label: subscribeLabel, action: 'sign-in' }

  if (status.monthlyActive) {
    if (status.planId === offer.plan && !status.managedOnWeb) {
      return { label: 'Current plan', action: 'current' }
    }
    if (!status.managedOnWeb) return { label: manageLabel, action: 'disabled' }
    return { label: manageLabel, action: 'portal' }
  }

  if (!billingEnabled) return { label: subscribeLabel, action: 'disabled' }
  return { label: subscribeLabel, action: 'checkout' }
}

// --- Error mapping --------------------------------------------------------
// Exact meanings (server/billing/policy.ts:28-40, index.ts errors):
// SUBSCRIBE = top-up attempted without a subscription; TOPUP = credits
// exhausted for a subscribed user; PENDING = a checkout is already in
// flight; CHECKOUT_COMPLETE = the requestId's checkout already finished;
// SUBSCRIPTION_EXISTS = already active/scheduled; OFFER_UNAVAILABLE =
// provider plan missing/misconfigured; UNAVAILABLE = billing off/down.

export function billingErrorMessage(code: string): string {
  switch (code) {
    case 'BILLING_SUBSCRIBE':
      return 'Subscribe to a plan first — top-ups need an active subscription.'
    case 'BILLING_TOPUP':
      return "You're out of credits. Top up to keep going."
    case 'BILLING_PENDING':
      return 'A checkout is already in progress. Finish it, then try again.'
    case 'BILLING_CHECKOUT_COMPLETE':
      return 'That checkout is already complete.'
    case 'BILLING_SUBSCRIPTION_EXISTS':
      return 'You already have a subscription. Manage it instead of subscribing again.'
    case 'BILLING_OFFER_UNAVAILABLE':
      return "That plan isn't available right now."
    case 'BILLING_UNAVAILABLE':
      return 'Billing is unavailable.'
    case 'INVALID_REQUEST':
      return 'That request was invalid. Please try again.'
    default:
      return "Couldn't open checkout. Try again."
  }
}

// --- Request ids ----------------------------------------------------------
// Exact accepts a UUID or a 43-char base64url string (policy.ts:16-18).
// Prefer crypto.randomUUID; fall back to 32 random bytes base64url-coded
// (43 chars, no padding), then to Math.random. All guarded: never throws.

type CryptoLike = {
  randomUUID?: () => string
  getRandomValues?: <T extends ArrayBufferView>(array: T) => T
}

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += BASE64URL[a >> 2]
    out += BASE64URL[((a & 3) << 4) | (b >> 4)]
    if (i + 1 < bytes.length) out += BASE64URL[((b & 15) << 2) | (c >> 6)]
    if (i + 2 < bytes.length) out += BASE64URL[c & 63]
  }
  return out
}

export function newRequestId(): string {
  const cryptoObj = (globalThis as { crypto?: CryptoLike }).crypto
  try {
    if (cryptoObj?.randomUUID) return cryptoObj.randomUUID()
  } catch {
    // fall through to byte-based ids
  }
  try {
    if (cryptoObj?.getRandomValues) {
      return bytesToBase64Url(cryptoObj.getRandomValues(new Uint8Array(32)))
    }
  } catch {
    // fall through to Math.random
  }
  let out = ''
  for (let i = 0; i < 43; i++) {
    out += BASE64URL[Math.floor(Math.random() * 64)]
  }
  return out
}

// --- Normalization --------------------------------------------------------

const DECISIONS: BillingDecision[] = ['ready', 'subscribe', 'topup', 'unavailable']
const MODES: BillingMode[] = ['off', 'test', 'live']

/**
 * Coerce an untrusted `billing:status` payload to the client view:
 * canonical plan id, strict boolean/number fields, and the decision
 * recomputed from credits/subscription when the server's is missing or
 * invalid. Non-object garbage yields FREE_STATUS (a fresh copy).
 */
export function normalizeStatus(raw: unknown): BillingStatus {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...FREE_STATUS }
  }
  const r = raw as Record<string, unknown>
  const mode = MODES.includes(r.mode as BillingMode) ? (r.mode as BillingMode) : 'off'
  const credits =
    typeof r.credits === 'number' && Number.isFinite(r.credits) ? r.credits : null
  const monthlyActive = r.monthlyActive === true
  const decision = DECISIONS.includes(r.decision as BillingDecision)
    ? (r.decision as BillingDecision)
    : decisionFor(credits, monthlyActive)
  return {
    mode,
    decision,
    credits,
    monthlyActive,
    planId: typeof r.planId === 'string' ? canonicalPlanId(r.planId) : null,
    managedOnWeb: r.managedOnWeb === true,
    checkoutPending: r.checkoutPending === true,
  }
}

// --- Hand-built Convex refs -----------------------------------------------
// Same pattern as the old lib/chat.ts: importing the backend's generated
// API breaks native bundling, so functions are referenced by name with
// Symbol.for('functionName'). Backend module is `billing` (flat):
// billing:status (query), billing:checkout / billing:portal (mutations
// per the S10 spec; backend chat may register actions instead — see the
// open contract question in the S10 report).

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

function mutationRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'mutation', 'public', Args, Return>
}

/** billing:status — plan, credits, billing mode and checkout state. */
export const statusRef = queryRef<Record<string, never>, RawBillingStatus>('billing:status')

/** billing:checkout — open Stripe checkout for a plan or a top-up. */
export const checkoutRef = mutationRef<
  { offer: 'lite' | 'factory' | 'topup'; requestId: string; amountCents?: number },
  { url: string }
>('billing:checkout')

/** billing:portal — open the Stripe customer portal (manage/cancel). */
export const portalRef = mutationRef<Record<string, never>, { url: string }>('billing:portal')
