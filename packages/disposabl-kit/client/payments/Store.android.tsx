import { One } from 'one'
import {
  PlayBilling,
  PlayBillingHost,
  type PlayReceipt,
} from '../../../../apps/app/native/PlayBilling.kt'
import { legacyPlan, plans, storeProductFor, topups } from '../../payments'
import type { NativeStore, StoreEvents } from './types'

// Convex verifies, then acknowledges or consumes each purchase after Autumn
// records it. The listener and foreground refresh may see the same token.
const pending = new Map<string, Promise<void>>()
async function deliver(item: PlayReceipt, events: StoreEvents, restoring = false) {
  const product = storeProductFor(item.productId)
  if (!product) return
  if (item.pending) return events.pending()
  if (!item.token) return events.fail()
  const existing = pending.get(item.token)
  if (existing) return existing
  const result = events.deliver({
    store: 'google',
    token: item.token,
    subscription: 'name' in product,
    ...(product === legacyPlan && restoring && { restore: true }),
  })
  pending.set(item.token, result)
  try {
    await result
  } finally {
    pending.delete(item.token)
  }
}

async function restore(events: StoreEvents, active?: () => boolean) {
  for (const item of await PlayBilling.restore()) {
    if (active && !active()) return
    await deliver(item, events, !active)
  }
}

export const store: NativeStore = {
  id: 'google',
  Host: () => (
    <PlayBillingHost style={{ position: 'absolute', width: 1, height: 1, pointerEvents: 'none' }} />
  ),
  listen(events) {
    let active = true
    const recover = () =>
      void restore(events, () => active).catch(() => {
        if (active) events.fail()
      })
    const remove = PlayBilling.onUpdate((status, items) => {
      if (status === 'cancelled') return events.cancel()
      if (status !== 'purchased' || !items.length) return events.fail()
      for (const item of items) void deliver(item, events).catch(events.fail)
    })
    const unsubscribe = One.AppState.subscribe((state) => {
      if (state === 'active') recover()
    })
    recover()
    return () => {
      active = false
      remove()
      unsubscribe()
      void PlayBilling.disconnect().catch(() => {})
    }
  },
  async load() {
    const prices = await PlayBilling.prices(
      plans.map((p) => p.id),
      topups.map((p) => p.id),
    )
    return Object.fromEntries(Object.entries(prices).map(([id, price]) => [id, { price }]))
  },
  async buy(product, offer, account, events) {
    if ('name' in product) {
      const owned = await PlayBilling.restore()
      if (owned.some((item) => item.productId === legacyPlan.id)) return events.restoreRequired()
    }
    await PlayBilling.buy(product.id, 'name' in product, offer.price, account)
  },
  restore,
  async manage() {
    await One.Linking.open('https://play.google.com/store/account/subscriptions')
  },
}
