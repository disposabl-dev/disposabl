import { useAction, useMutation } from 'convex/react'
import { Button } from 'one/ui'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { api } from '../../../backend/convex/_generated/api'
import { isSubscription, plans, topups, type Product } from '../../payments'
import { AppLogo } from '../AppLogo'
import { openExternalUrl, subscribeActive } from './native'
import { openCheckout } from './open'
import { TestStore, type TestOrder } from './TestStore'
import type { NativeStore, Offer, StoreEvents } from './types'
import './payments.css'

type Props = { store?: NativeStore; es?: boolean; visible?: boolean; site?: string; defaultExpanded?: boolean }
type Status = typeof api.payments.current._returnType

function paymentErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const data = 'data' in error ? (error as { data?: unknown }).data : undefined
    if (typeof data === 'string' && data.trim().length > 0 && data.trim().length <= 140) {
      return data.trim()
    }
  }
  return fallback
}

export function Payments({ defaultExpanded = true, site }: { defaultExpanded?: boolean; site?: string } = {}) {
  return usePaymentPanel({ defaultExpanded, site })
}

// The sheet may unmount its content when closed. Keep the store connection and
// transaction listener alive for the whole signed-in session.
export type StoreSessionContext = {
  panel: ReactNode
  status?: Status
  refresh: () => Promise<Status | undefined>
  buy: (product: Product) => Promise<void>
  ensureOffers: () => void
  offers?: Record<string, Offer>
  busy: boolean
  enabled: boolean
  testing: boolean
  notice: string
}

const Panel = createContext<StoreSessionContext | null>(null)

export function StoreSession({
  children,
  store,
  es = false,
  visible = true,
  site,
}: {
  store: NativeStore
  es?: boolean
  visible?: boolean
  site?: string
  children: ReactNode
}) {
  const {
    panel,
    testStoreDialog,
    status,
    refresh,
    buy,
    ensureOffers,
    offers,
    busy,
    enabled,
    testing,
    notice,
  } = usePaymentPanelController({
    store,
    es,
    visible,
    site,
    defaultExpanded: true,
  })
  const Host = store.Host
  const value = useMemo(
    () => ({ panel, status, refresh, buy, ensureOffers, offers, busy, enabled, testing, notice }),
    [panel, status, refresh, buy, ensureOffers, offers, busy, enabled, testing, notice],
  )
  return (
    <Panel.Provider value={value}>
      {Host ? <Host /> : null}
      {children}
      {testStoreDialog}
    </Panel.Provider>
  )
}

export function StorePanel() {
  return useContext(Panel)?.panel ?? null
}

export function useStorePaymentStatus() {
  return useContext(Panel)?.status
}

export function useStoreSession() {
  return useContext(Panel)
}

function usePaymentPanel(props: Props) {
  return usePaymentPanelController(props).panel
}

function usePaymentPanelController({
  store,
  es = false,
  visible = true,
  site,
  defaultExpanded = true,
}: Props) {
  const current = useAction(api.payments.current)
  const open = useAction(api.payments.open)
  const prepare = useAction(api.payments.prepare)
  const sync = useAction(api.payments.sync)
  const beginTest = useMutation(api.testStore.begin)
  const confirmTest = useAction(api.testStore.confirm)
  const endTest = useAction(api.testStore.endSubscription)
  const [order, setOrder] = useState<TestOrder>()
  const [status, setStatus] = useState<Status>()
  const [offers, setOffers] = useState<Record<string, Offer>>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [offersRequested, setOffersRequested] = useState(false)
  const enabled = !!store && !!status?.[store.id]
  const testing = !!store && !enabled && !!status?.testStores?.includes(store.id)
  const ensureOffers = useCallback(() => setOffersRequested(true), [])

  const refresh = useCallback(async () => {
    try {
      const result = await current()
      setStatus(result)
      setFailed(false)
      return result
    } catch {
      setFailed(true)
    }
  }, [current])

  const events = useMemo<StoreEvents>(
    () => ({
      async deliver(receipt) {
        await sync({ receipt })
        await refresh()
        setBusy(false)
        setNotice(es ? 'Saldo actualizado.' : 'Balance updated.')
      },
      restoreRequired() {
        setBusy(false)
        setNotice(
          es
            ? 'Restaura tus compras para sincronizar tu suscripción.'
            : 'Tap Restore purchases to sync your active subscription.',
        )
      },
      pending() {
        setBusy(false)
        setNotice(es ? 'Compra pendiente de aprobación.' : 'Waiting for store approval.')
      },
      cancel() {
        setBusy(false)
        setNotice('')
      },
      fail(error?: unknown) {
        setBusy(false)
        const fallback = es
          ? 'No se pudo verificar la compra. Vuelve a intentarlo.'
          : 'Couldn’t verify the purchase. Try restoring purchases.'
        setNotice(paymentErrorMessage(error, fallback))
      },
    }),
    [sync, refresh, es],
  )

  useEffect(() => {
    void refresh()
    return subscribeActive(() => void refresh())
  }, [refresh])

  // Listen while signed in, even with Settings closed, for delayed approvals
  // and unfinished purchases from an earlier launch.
  useEffect(() => {
    if (enabled && store) return store.listen(events)
  }, [enabled, store, events])

  // Eagerly preload native store offers as soon as billing is enabled so
  // tapping a plan card directly in Chat opens the native purchase sheet instantly.
  useEffect(() => {
    if (!enabled || !store) return
    if (offers && Object.keys(offers).length > 0) return
    let closed = false
    void store.load().then(
      (items) => {
        if (!closed && Object.keys(items).length > 0) setOffers(items)
      },
      () => {
        // Leave offers undefined so an explicit buy() tap retries cleanly.
      },
    )
    return () => {
      closed = true
    }
  }, [visible, offersRequested, expanded, store, enabled, offers])

  const buy = useCallback(
    async (product: Product) => {
      if (busy || order) return
      setBusy(true)
      setNotice('')
      try {
        if (store) {
          const latestStatus = status ?? (await refresh())
          const storeEnabled = !!latestStatus?.[store.id]
          const storeTesting = !storeEnabled && !!latestStatus?.testStores?.includes(store.id)
          if (storeTesting) {
            const id = await beginTest({ store: store.id, productId: product.id })
            setOrder({ product, id })
            setBusy(false)
            return
          }
          if (!storeEnabled) {
            setBusy(false)
            setNotice(
              es
                ? 'Compras en la app no disponibles en esta compilación.'
                : 'In-app purchases unavailable in this build.',
            )
            return
          }
          let offer = offers?.[product.id]
          if (!offer) {
            const loaded = await store.load().catch(() => ({}) as Record<string, Offer>)
            if (Object.keys(loaded).length > 0) {
              setOffers((prev) => ({ ...(prev ?? {}), ...loaded }))
            }
            offer = loaded[product.id]
          }
          if (!offer) {
            setBusy(false)
            setNotice(
              es
                ? 'Este plan aún no está disponible en la tienda.'
                : 'This plan isn’t available in the store yet.',
            )
            return
          }
          const account = await prepare({ productId: product.id, store: store.id })
          await store.buy(product, offer, account, events)
        } else {
          const { url } = await open({ productId: product.id })
          await openCheckout(url)
          setBusy(false)
        }
      } catch (error) {
        events.fail(error)
      }
    },
    [busy, order, store, status, refresh, beginTest, offers, events, prepare, open, es],
  )

  async function manage() {
    if (busy || order || !status?.plan) return
    setBusy(true)
    setNotice('')
    try {
      if (store && status.source === 'test') {
        const currentPlan = plans.find((p) => p.id === status.plan) ?? plans[0]
        setOrder({ product: currentPlan, end: true })
        setBusy(false)
      } else if (store && status.source === store.id) {
        await store.manage()
        await refresh()
        setBusy(false)
      } else if (!store && status.source === 'web') {
        const { url } = await open({})
        await openCheckout(url)
        setBusy(false)
      } else {
        setBusy(false)
        setNotice(
          es
            ? 'Administra tu plan en la tienda donde lo compraste.'
            : 'Manage this subscription in the store where it was purchased.',
        )
      }
    } catch {
      setBusy(false)
      setNotice(es ? 'No se pudo abrir la gestión.' : 'Couldn’t open subscription management.')
    }
  }

  async function restore() {
    if (busy || !store) return
    setBusy(true)
    setNotice('')
    try {
      await store.restore(events)
      await refresh()
      setBusy(false)
      setNotice((prev) => prev || (es ? 'Compras sincronizadas.' : 'Purchases synced.'))
    } catch (error) {
      events.fail(error)
    }
  }

  async function confirmTestOrder() {
    if (!order || busy) return
    setBusy(true)
    setNotice('')
    try {
      if ('end' in order) await endTest({})
      else await confirmTest({ id: order.id })
      await refresh()
      setOrder(undefined)
      setNotice(es ? 'Saldo actualizado.' : 'Balance updated.')
    } catch {
      setNotice(es ? 'No se pudo completar la prueba.' : 'Test action failed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const activePlan = plans.find((p) => p.id === status?.plan) ?? null
  const storeUnavailable = !!store && !enabled && !testing
  const pricesLoading = !!store && enabled && offers === undefined
  const priceLabel = (product: Product) => {
    const suffix = isSubscription(product) ? (es ? '/mes' : '/mo') : ''
    if (store && enabled) {
      const local = offers?.[product.id]?.price
      return local ? local + suffix : '—'
    }
    return `$${product.dollars}${suffix}`
  }

  const openLegal = (path: string) => {
    const target = site ? new URL(path, site).href : `https://www.disposabl.dev${path}`
    void openExternalUrl(target).catch(() => {})
  }

  const showBalanceActions = !defaultExpanded || !!activePlan || failed

  const panel = (
    <div className="payments">
      <div className="payment-balance-card">
        <div className="payment-balance-top">
          <div>
            <div className="payment-eyebrow">{es ? 'Créditos' : 'Credits'}</div>
            <div className="payment-balance-value">
              {status ? Math.floor(status.credits).toLocaleString() : failed ? '—' : '…'}
            </div>
          </div>
          {activePlan || (status?.sandbox && status?.source === 'test') ? (
            <div className="payment-balance-badges">
              {activePlan ? (
                <span className="payment-pill payment-pill-active">{activePlan.name}</span>
              ) : null}
              {status?.sandbox && status?.source === 'test' ? (
                <span className="payment-pill">Test mode</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {showBalanceActions ? (
          <div className="payment-balance-actions">
            {!defaultExpanded ? (
              <Button className="payment-ghost" onClick={() => setExpanded((v) => !v)}>
                {expanded ? (es ? 'Ocultar' : 'Hide') : es ? 'Planes' : 'Plans'}
              </Button>
            ) : null}
            {activePlan ? (
              <Button className="payment-ghost" disabled={busy} onClick={() => void manage()}>
                {status?.source === 'test'
                  ? es
                    ? 'Finalizar prueba'
                    : 'End test plan'
                  : es
                    ? 'Administrar plan'
                    : 'Manage plan'}
              </Button>
            ) : null}
            {failed ? (
              <Button className="payment-ghost" disabled={busy} onClick={() => void refresh()}>
                {es ? 'Reintentar' : 'Retry'}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {notice ? (
        <div className="payment-notice" role="status">
          {notice}
        </div>
      ) : null}

      {expanded ? (
        <div className="payment-catalog">
          <div className="payment-grid">
            {plans.map((plan) => {
              const isCurrent = status?.plan === plan.id
              const isFeatured =
                plans.length > 1 && plan.dollars === Math.max(...plans.map((p) => p.dollars))
              const otherStoreActive =
                !!activePlan &&
                !!status?.source &&
                (store
                  ? status.source !== store.id && status.source !== 'test'
                  : status.source !== 'web')
              const offerMissing = !!store && enabled && !offers?.[plan.id]
              const disabled =
                busy ||
                isCurrent ||
                otherStoreActive ||
                storeUnavailable ||
                pricesLoading ||
                offerMissing

              return (
                <div
                  key={plan.id}
                  className={`payment-tier-card${isCurrent ? ' is-current' : ''}${isFeatured ? ' is-featured' : ''}`}
                >
                  <div className="payment-tier-head">
                    <div className="payment-tier-name-row">
                      <AppLogo size={17} />
                      <strong>{plan.name}</strong>
                      {isCurrent ? (
                        <span className="payment-tag payment-tag-active">
                          {es ? 'Activo' : 'Current'}
                        </span>
                      ) : isFeatured ? (
                        <span className="payment-tag payment-tag-popular">
                          {es ? 'Popular' : 'Popular'}
                        </span>
                      ) : null}
                    </div>
                    <div className="payment-price">{priceLabel(plan)}</div>
                  </div>
                  <div className="payment-caption">
                    {plan.credits.toLocaleString()} {es ? 'créditos / mes' : 'credits / mo'}
                  </div>
                  <Button
                    className={
                      isFeatured && !isCurrent ? 'payment-buy payment-buy-coral' : 'payment-buy'
                    }
                    disabled={disabled}
                    onClick={() => void buy(plan)}
                  >
                    {isCurrent
                      ? es
                        ? 'Actual'
                        : 'Current'
                      : activePlan
                        ? es
                          ? 'Cambiar'
                          : 'Switch'
                        : es
                          ? 'Elegir'
                          : 'Choose'}
                  </Button>
                </div>
              )
            })}
          </div>

          {topups.map((pack) => {
            const offerMissing = !!store && enabled && !offers?.[pack.id]
            const disabled = busy || storeUnavailable || pricesLoading || offerMissing
            return (
              <div key={pack.id} className="payment-topup-card">
                <div className="payment-label">
                  <strong>{es ? 'Recarga' : 'Top-Up'}</strong>
                  <span className="payment-caption">
                    {pack.credits.toLocaleString()} {es ? 'créditos' : 'credits'}
                  </span>
                </div>
                <Button
                  className="payment-topup-btn"
                  disabled={disabled}
                  onClick={() => void buy(pack)}
                >
                  {es ? `Comprar ${priceLabel(pack)}` : `Buy ${priceLabel(pack)}`}
                </Button>
              </div>
            )
          })}

          {storeUnavailable ? (
            <p className="payment-legal">
              {es
                ? 'Compras en la app no disponibles en esta compilación.'
                : 'In-app purchases unavailable in this build.'}
            </p>
          ) : null}

          {store ? (
            <div className="payment-store-footer">
              {enabled ? (
                <Button className="payment-ghost" disabled={busy} onClick={() => void restore()}>
                  {es ? 'Restaurar compras' : 'Restore purchases'}
                </Button>
              ) : null}
              <p className="payment-legal">
                {es
                  ? 'Renovación automática mensual salvo cancelación 24 h antes en ajustes de tu tienda.'
                  : 'Auto-renews monthly unless canceled 24h before renewal in store account settings.'}
              </p>
              <div className="payment-legal-links">
                <Button className="payment-link" onClick={() => openLegal('/legal/terms-of-use')}>
                  {es ? 'Términos de uso' : 'Terms of Use'}
                </Button>
                <span>·</span>
                <Button className="payment-link" onClick={() => openLegal('/legal/privacy')}>
                  {es ? 'Privacidad' : 'Privacy Policy'}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {!store && order ? (
        <TestStore
          order={order}
          es={es}
          busy={busy}
          error={notice}
          close={(declined) => {
            setOrder(undefined)
            if (declined) setNotice(es ? 'Pago rechazado (prueba).' : 'Test payment declined.')
          }}
          confirm={() => void confirmTestOrder()}
        />
      ) : null}
    </div>
  )

  const testStoreDialog =
    store && order ? (
      <TestStore
        order={order}
        es={es}
        busy={busy}
        error={notice}
        close={(declined) => {
          setOrder(undefined)
          if (declined) setNotice(es ? 'Pago rechazado (prueba).' : 'Test payment declined.')
        }}
        confirm={() => void confirmTestOrder()}
      />
    ) : null

  return {
    panel,
    testStoreDialog,
    status,
    refresh,
    buy,
    ensureOffers,
    offers,
    busy,
    enabled,
    testing,
    notice,
  }
}
