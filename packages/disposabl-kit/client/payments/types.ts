import type { Product, Receipt, Store } from '../../payments'

export type Offer = { price: string }
export type StoreEvents = {
  deliver: (receipt: Receipt) => Promise<void>
  restoreRequired: () => void
  pending: () => void
  cancel: () => void
  fail: (error?: unknown) => void
}

export type NativeStore = {
  id: Store
  Host?: () => import('react').ReactNode
  listen: (events: StoreEvents) => () => void
  load: () => Promise<Record<string, Offer>>
  buy: (product: Product, offer: Offer, account: string, events: StoreEvents) => Promise<void>
  restore: (events: StoreEvents) => Promise<void>
  manage: () => Promise<void>
}
