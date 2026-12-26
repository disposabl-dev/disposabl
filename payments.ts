import { resolveFeatures } from '@disposabl/kit/features'
import {
  creditsFromUsage,
  definePaymentsCatalog,
  isSubscription,
  type Receipt,
  type Store,
} from '@disposabl/kit/payments'
import type { BillingConfig } from '@disposabl/kit/server/payments/autumn'
import type { LegacyRestoreConfig } from '@disposabl/kit/server/payments/legacy'
import type { StoreConfig } from '@disposabl/kit/server/payments/stores'
import project from './disposabl.json'

const { androidApplicationId, iosBundleId } = resolveFeatures(project)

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
    autumnPlanId: 'disposabl_monthly',
    sandboxAutumnPlanId: 'disposabl_legacy_monthly',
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
    autumnPlanId: 'disposabl_topup',
  },
] as const

export const catalog = definePaymentsCatalog({
  creditFeature: 'disposabl_credits',
  plans,
  topups,
})

// The published $5/month subscription (750 credits/month) preserves its historical
// App Store and Play Store product ID so existing subscribers renew and restore cleanly.
export const legacyPlan = plans[0]
export const subscriptions = plans
export const products = catalog.products

export type PlanProduct = (typeof plans)[number]
export type TopupProduct = (typeof topups)[number]
export type Product = (typeof products)[number]
export type StoreProduct = Product
export type { Receipt, Store }

export { creditsFromUsage, isSubscription }
export const productFor = catalog.productFor
export const storeProductFor = catalog.storeProductFor

export const billingConfig: BillingConfig = { catalog }
export const storeConfig: StoreConfig = {
  catalog,
  iosBundleId,
  androidApplicationId,
}
export const legacyRestoreConfig: LegacyRestoreConfig = {
  iosBundleId,
  appleAppId: 6805446871,
}
