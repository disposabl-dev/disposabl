// Store product IDs are also the public checkout choices. Only the server maps
// them to Autumn plans and quantities.
export const plans = [
  { id: 'disposabl_lite', name: 'Lite', dollars: 5, credits: 500 },
  { id: 'disposabl_factory', name: 'Factory', dollars: 99, credits: 10_000 },
] as const

export const topups = ([5, 10, 25, 50, 100] as const).map((dollars) => ({
  id: dollars === 5 ? ('credits_500_topup' as const) : (`disposabl_topup_${dollars}` as const),
  dollars,
  credits: dollars * 100,
}))

// The published product grants 750 despite the historical ID. It is only
// accepted from verified store transactions, never from a checkout request.
export const legacyPlan = {
  id: 'credits_500_monthly',
  name: 'Legacy',
  dollars: 5,
  credits: 750,
} as const
export const subscriptions = [...plans, legacyPlan]
export const products = [...plans, ...topups]
export type Product = (typeof products)[number]
export type StoreProduct = Product | typeof legacyPlan
export type Store = 'apple' | 'google'
export type Receipt = {
  store: Store
  token: string
  subscription: boolean
  restore?: boolean
  signedTransaction?: string
}

export function productFor(id: string) {
  return products.find((product) => product.id === id)
}

export function storeProductFor(id: string) {
  return id === legacyPlan.id ? legacyPlan : productFor(id)
}
