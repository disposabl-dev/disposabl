import { expect, test } from 'one/test'
import {
  FREE_STATUS,
  PLANS,
  TOPUP,
  billingErrorMessage,
  canonicalPlanId,
  ctaFor,
  decisionFor,
  formatMoney,
  isAllowedBillingUrl,
  isValidTopupCents,
  newRequestId,
  normalizeStatus,
  type BillingStatus,
} from '../lib/billing'

function status(partial: Partial<BillingStatus>): BillingStatus {
  return { ...FREE_STATUS, mode: 'test', ...partial }
}

test('decisionFor mirrors the Exact credit gate (exactly 10 is not ready)', async () => {
  await expect(decisionFor(10, false)).toBe('subscribe')
  await expect(decisionFor(10, true)).toBe('topup')
  await expect(decisionFor(11, true)).toBe('ready')
  await expect(decisionFor(11, false)).toBe('ready')
  await expect(decisionFor(0, false)).toBe('subscribe')
  await expect(decisionFor(0, true)).toBe('topup')
  await expect(decisionFor(null, true)).toBe('unavailable')
  await expect(decisionFor(null, false)).toBe('unavailable')
  await expect(decisionFor(Number.NaN, true)).toBe('unavailable')
})

test('canonicalPlanId maps provider ids and rejects unknown ones', async () => {
  await expect(canonicalPlanId('disposabl_factory')).toBe('factory')
  await expect(canonicalPlanId('factory')).toBe('factory')
  await expect(canonicalPlanId('disposabl_monthly')).toBe('lite')
  await expect(canonicalPlanId('lite')).toBe('lite')
  // Deliberate deviation from Exact: unknown ids are null, never "lite".
  await expect(canonicalPlanId('disposabl_pro')).toBe(null)
  await expect(canonicalPlanId('')).toBe(null)
  await expect(canonicalPlanId(null)).toBe(null)
  await expect(canonicalPlanId(undefined)).toBe(null)
})

test('plan catalog and top-up packs match Exact prices', async () => {
  await expect(PLANS.lite).toEqual({
    planId: 'disposabl_monthly',
    priceCents: 500,
    credits: 500,
    label: 'Lite',
  })
  await expect(PLANS.factory).toEqual({
    planId: 'disposabl_factory',
    priceCents: 9900,
    credits: 10000,
    label: 'Factory',
  })
  await expect(TOPUP.minCents).toBe(500)
  await expect([...TOPUP.packs]).toEqual([500, 2000, 5000, 10000, 20000])
  await expect(TOPUP.centsPerCredit).toBe(1)
})

test('isValidTopupCents requires a safe integer of at least 500', async () => {
  await expect(isValidTopupCents(499)).toBe(false)
  await expect(isValidTopupCents(500)).toBe(true)
  await expect(isValidTopupCents(1234)).toBe(true)
  await expect(isValidTopupCents(5.5)).toBe(false)
  await expect(isValidTopupCents(500.01)).toBe(false)
  await expect(isValidTopupCents(Number.NaN)).toBe(false)
  await expect(isValidTopupCents(Number.POSITIVE_INFINITY)).toBe(false)
  await expect(isValidTopupCents(-500)).toBe(false)
})

test('formatMoney drops decimals for whole dollars only', async () => {
  await expect(formatMoney(500)).toBe('$5')
  await expect(formatMoney(9900)).toBe('$99')
  await expect(formatMoney(0)).toBe('$0')
  await expect(formatMoney(550)).toBe('$5.50')
  await expect(formatMoney(5)).toBe('$0.05')
  await expect(formatMoney(1275)).toBe('$12.75')
})

test('isAllowedBillingUrl accepts only https Stripe billing hosts', async () => {
  await expect(isAllowedBillingUrl('https://checkout.stripe.com/c/pay/cs_test_a', 'checkout')).toBe(true)
  await expect(isAllowedBillingUrl('https://invoice.stripe.com/i/abc', 'checkout')).toBe(true)
  await expect(isAllowedBillingUrl('https://pay.stripe.com/c/pay/cs_live_a', 'checkout')).toBe(true)
  await expect(isAllowedBillingUrl('https://checkout.stripe.com:443/c/pay/x', 'checkout')).toBe(true)
  await expect(isAllowedBillingUrl('https://billing.stripe.com/p/session/x', 'portal')).toBe(true)

  await expect(isAllowedBillingUrl('http://checkout.stripe.com/c/pay/cs_test_a', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('https://evil.com/c/pay/cs_test_a', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('https://checkout.stripe.com.example.net/c/pay/x', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('https://user:pass@checkout.stripe.com/c/pay/x', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('https://checkout.stripe.com:8443/c/pay/x', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('not a url', 'checkout')).toBe(false)
  // Checkout and portal hosts are not interchangeable.
  await expect(isAllowedBillingUrl('https://billing.stripe.com/p/session/x', 'checkout')).toBe(false)
  await expect(isAllowedBillingUrl('https://checkout.stripe.com/c/pay/x', 'portal')).toBe(false)
})

test('normalizeStatus canonicalizes a well-formed server payload', async () => {
  const normalized = normalizeStatus({
    mode: 'live',
    credits: 42,
    monthlyActive: true,
    planId: 'disposabl_factory',
    managedOnWeb: true,
    checkoutPending: false,
  })
  await expect(normalized).toEqual({
    mode: 'live',
    decision: 'ready',
    credits: 42,
    monthlyActive: true,
    planId: 'factory',
    managedOnWeb: true,
    checkoutPending: false,
  })
})

test('normalizeStatus recomputes a missing or invalid decision', async () => {
  await expect(
    normalizeStatus({
      mode: 'test',
      credits: 3,
      monthlyActive: true,
      planId: 'lite',
      managedOnWeb: true,
      checkoutPending: true,
      decision: 'bogus',
    }).decision,
  ).toBe('topup')
  await expect(
    normalizeStatus({
      mode: 'test',
      credits: 3,
      monthlyActive: false,
      planId: null,
      managedOnWeb: false,
      checkoutPending: false,
    }).decision,
  ).toBe('subscribe')
})

test('normalizeStatus falls back to FREE_STATUS on garbage', async () => {
  for (const garbage of [null, undefined, 42, 'billing', [], true]) {
    await expect(normalizeStatus(garbage)).toEqual(FREE_STATUS)
  }
  const coerced = normalizeStatus({
    mode: 'sideways',
    credits: 'lots',
    monthlyActive: 'yes',
    planId: 42,
    managedOnWeb: 1,
    checkoutPending: null,
  })
  await expect(coerced).toEqual(FREE_STATUS)
})

test('ctaFor implements the pricing startPlan branches', async () => {
  const lite: BillingStatus = status({ monthlyActive: false, planId: null, credits: 0 })

  // Signed out: sign-in first, label still advertises the plan.
  await expect(ctaFor(lite, { kind: 'plan', plan: 'lite' }, false)).toEqual({
    label: 'Subscribe to Lite',
    action: 'sign-in',
  })

  // Inactive + payments live/test: checkout.
  await expect(ctaFor(lite, { kind: 'plan', plan: 'lite' }, true)).toEqual({
    label: 'Subscribe to Lite',
    action: 'checkout',
  })
  await expect(ctaFor(lite, { kind: 'plan', plan: 'factory' }, true)).toEqual({
    label: 'Subscribe to Factory',
    action: 'checkout',
  })

  // Inactive + billing off or payments disabled: disabled.
  await expect(ctaFor(status({ mode: 'off', credits: null }), { kind: 'plan', plan: 'lite' }, true)).toEqual({
    label: 'Subscribe to Lite',
    action: 'disabled',
  })
  await expect(ctaFor(lite, { kind: 'plan', plan: 'lite' }, true, false)).toEqual({
    label: 'Subscribe to Lite',
    action: 'disabled',
  })

  // Active on this plan, web-managed: portal.
  const activeLiteWeb = status({ monthlyActive: true, planId: 'lite', managedOnWeb: true, credits: 100 })
  await expect(ctaFor(activeLiteWeb, { kind: 'plan', plan: 'lite' }, true)).toEqual({
    label: 'Manage billing',
    action: 'portal',
  })

  // Active on this plan, not web-managed: current, not pressable.
  const activeLiteNative = status({ monthlyActive: true, planId: 'lite', managedOnWeb: false, credits: 100 })
  await expect(ctaFor(activeLiteNative, { kind: 'plan', plan: 'lite' }, true)).toEqual({
    label: 'Current plan',
    action: 'current',
  })

  // Active on the other plan, web-managed: portal (switch via portal).
  await expect(ctaFor(activeLiteWeb, { kind: 'plan', plan: 'factory' }, true)).toEqual({
    label: 'Manage billing',
    action: 'portal',
  })
})

test('ctaFor handles top-up offers', async () => {
  const active = status({ monthlyActive: true, planId: 'lite', credits: 5 })
  await expect(ctaFor(active, { kind: 'topup', amountCents: 500 }, true)).toEqual({
    label: 'Add credits',
    action: 'checkout',
  })
  await expect(ctaFor(active, { kind: 'topup', amountCents: 500 }, false)).toEqual({
    label: 'Top up credits',
    action: 'sign-in',
  })
  // No subscription: server would reject with BILLING_SUBSCRIBE, so no CTA.
  await expect(ctaFor(status({ credits: 0 }), { kind: 'topup', amountCents: 500 }, true)).toEqual({
    label: 'Top up credits',
    action: 'disabled',
  })
})

test('billingErrorMessage covers every Exact billing code', async () => {
  for (const code of [
    'BILLING_SUBSCRIBE',
    'BILLING_TOPUP',
    'BILLING_PENDING',
    'BILLING_CHECKOUT_COMPLETE',
    'BILLING_SUBSCRIPTION_EXISTS',
    'BILLING_OFFER_UNAVAILABLE',
    'BILLING_UNAVAILABLE',
    'INVALID_REQUEST',
    'SOMETHING_ELSE',
  ]) {
    const message = billingErrorMessage(code)
    await expect(typeof message).toBe('string')
    await expect(message.length > 0).toBe(true)
  }
  await expect(billingErrorMessage('BILLING_UNAVAILABLE')).toBe('Billing is unavailable.')
})

test('newRequestId returns a UUID or 43-char base64url id', async () => {
  const id = newRequestId()
  const valid = /^[a-f0-9-]{36}$/.test(id) || /^[A-Za-z0-9_-]{43}$/.test(id)
  await expect(valid).toBe(true)
  await expect(newRequestId() !== id).toBe(true)
})
