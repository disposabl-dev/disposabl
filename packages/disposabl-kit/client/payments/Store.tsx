import { One } from 'one'
import { legacyPlan, storeProductFor, products } from '../../payments'
import type { NativeStore, StoreEvents } from './types'

type Transaction = Awaited<ReturnType<typeof One.Purchases.getCurrentEntitlements>>[number]

const inFlight = new Map<string, Promise<void>>()

async function deliver(item: Transaction, events: StoreEvents, finish = true, restore = false) {
  const product = storeProductFor(item.productId)
  if (!product) return
  // The purchase sheet, listener and unfinished queue can report the same sale.
  const pending = inFlight.get(item.id)
  if (pending) return pending
  const verified = events.deliver({
    store: 'apple',
    token: item.id,
    subscription: 'name' in product,
    ...(product === legacyPlan && restore && { signedTransaction: item.jws, restore: true }),
  })
  if (!finish) return verified
  const delivery = verified.then(() => One.Purchases.finishTransaction(item.id))
  inFlight.set(item.id, delivery)
  try {
    await delivery
  } finally {
    inFlight.delete(item.id)
  }
}

export const store: NativeStore = {
  id: 'apple',
  listen(events) {
    const remove = One.Purchases.addTransactionListener((update) => {
      if (update.status === 'verified' && update.transaction) {
        void deliver(update.transaction, events).catch(events.fail)
      }
    })
    void One.Purchases.getUnfinishedTransactions()
      .then(async (items) => {
        for (const item of items) await deliver(item, events).catch(events.fail)
      })
      .catch(events.fail)
    return remove
  },
  async load() {
    const available = await One.Purchases.getProducts(products.map((product) => product.id))
    return Object.fromEntries(available.map((item) => [item.id, { price: item.displayPrice }]))
  },
  async buy(product, _offer, account, events) {
    if ('name' in product) {
      const owned = await One.Purchases.getCurrentEntitlements()
      if (owned.some((item) => item.productId === legacyPlan.id)) return events.restoreRequired()
    }
    const result = await One.Purchases.purchase(product.id, account)
    if (result.status === 'cancelled') return events.cancel()
    if (result.status === 'pending') return events.pending()
    if (!result.transaction) return events.fail()
    await deliver(result.transaction, events)
  },
  async restore(events) {
    await One.Purchases.sync()
    const owned = await One.Purchases.getCurrentEntitlements()
    const unfinished = await One.Purchases.getUnfinishedTransactions()
    const pending = new Set(unfinished.map((item) => item.id))
    // Restore subscriptions before consumable top-ups. An active entitlement
    // can already be finished, or it can also appear in the unfinished queue.
    for (const item of owned) await deliver(item, events, pending.delete(item.id), true)
    for (const item of unfinished) {
      if (pending.has(item.id)) await deliver(item, events, true, true)
    }
  },
  manage: () => One.Purchases.showManageSubscriptions(),
}
