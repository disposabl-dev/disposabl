// Store product IDs are also the public checkout choices. Only the server maps
// them to Autumn plans and quantities.
export const plans = [
  {
    id: 'credits_500_monthly',
    kind: 'subscription',
    name: 'Lite',
    tagline: '750 credits every month',
    dollars: 5,
    credits: 750,
  },
  {
    id: 'disposabl_factory',
    kind: 'subscription',
    name: 'Factory',
    tagline: '10,000 credits every month',
    dollars: 49,
    credits: 10_000,
  },
] as const

export const topups = [
  {
    id: 'credits_500_topup',
    kind: 'topup',
    name: 'Credit Pack',
    tagline: '500 non-expiring credits',
    dollars: 5,
    credits: 500,
  },
] as const

// The published $5/month subscription (750 credits/month) preserves its historical
// App Store and Play Store product ID so existing subscribers renew and restore cleanly.
export const legacyPlan = plans[0]
export const subscriptions = plans
export const products = [...plans, ...topups]

export type PlanProduct = (typeof plans)[number]
export type TopupProduct = (typeof topups)[number]
export type Product = (typeof products)[number]
export type StoreProduct = Product
export type Store = 'apple' | 'google'

export type Receipt = {
  store: Store
  token: string
  subscription: boolean
  restore?: boolean
  signedTransaction?: string
}

export function isSubscription(product: Product): product is PlanProduct {
  return product.kind === 'subscription'
}

export function productFor(id: string): Product | undefined {
  return products.find((product) => product.id === id)
}

export function storeProductFor(id: string): StoreProduct | undefined {
  return productFor(id)
}

// 1 credit = $0.01 of metered AI/build usage (matching $5 = 500 top-up credits).
export function creditsFromUsage(usage: {
  costUsd?: number
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
}): number {
  const cost = usage.costUsd ?? 0
  if (Number.isFinite(cost) && cost > 0) {
    return Math.max(1, Math.ceil(cost * 100))
  }
  const input = Math.max(0, usage.inputTokens ?? 0)
  const cached = Math.min(input, Math.max(0, usage.cachedInputTokens ?? 0))
  const uncachedInput = Math.max(0, input - cached)
  const output = Math.max(0, usage.outputTokens ?? 0)
  if (uncachedInput === 0 && cached === 0 && output === 0) return 0
  const estimatedUsd =
    (uncachedInput * 1.5 + cached * 0.15 + output * 6.0) / 1_000_000
  return Math.max(1, Math.ceil(estimatedUsd * 100))
}
