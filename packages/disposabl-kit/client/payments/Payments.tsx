import { useAction, useMutation } from 'convex/react'
import { One } from 'one'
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
import { legacyPlan, plans, subscriptions, topups, type Product } from '../../payments'
import { openCheckout } from './open'
import { TestStore, type TestOrder } from './TestStore'
import type { NativeStore, Offer, StoreEvents } from './types'
import './payments.css'

type Props = { store?: NativeStore; es?: boolean; visible?: boolean }
type Status = typeof api.payments.current._returnType

export function Payments() {
  return usePaymentPanel({})
}

// The sheet may unmount its content when closed. Keep the store connection and
// transaction listener alive for the whole signed-in session.
const Panel = createContext<ReactNode>(null)

export function StoreSession({ children, ...props }: Required<Props> & { children: ReactNode }) {
  const panel = usePaymentPanel(props)
  const Host = props.store.Host
  return (
    <Panel.Provider value={panel}>
      {Host ? <Host /> : null}
      {children}
    </Panel.Provider>
  )
}

export function StorePanel() {
  return useContext(Panel)
}

function usePaymentPanel({ store, es = false, visible = true }: Props) {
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
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState(topups[0]!)
  const enabled = !!store && !!status?.[store.id]
  const testing = !!store && !enabled && !!status?.testStores?.includes(store.id)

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
            ? 'Restaura tu suscripción de 750 créditos antes de comprar otro plan.'
            : 'Choose Restore purchases to keep your 750-credit subscription.',
        )
      },
      pending() {
        setBusy(false)
        setNotice(es ? 'Compra pendiente.' : 'Waiting for store approval.')
      },
      cancel() {
        setBusy(false)
        setNotice('')
      },
      fail() {
        setBusy(false)
        setNotice(
          es
            ? 'No se pudo verificar la compra. Vuelve a intentarlo.'
            : 'Couldn’t verify the purchase. Try restoring purchases.',
        )
      },
    }),
    [sync, refresh, es],
  )

  useEffect(() => {
    void refresh()
    if (One.platform === 'web') return
    return One.AppState.subscribe((state) => {
      if (state === 'active') void refresh()
    })
  }, [refresh])

  useEffect(() => {
    if (!visible) setOrder(undefined)
  }, [visible])

  // Listen while signed in, even with Settings closed, for delayed approvals
  // and unfinished purchases from an earlier launch.
  useEffect(() => {
    if (enabled && store) return store.listen(events)
  }, [enabled, store, events])

  useEffect(() => {
    if (!visible || !expanded || !enabled || !store) return
    let closed = false
    void store.load().then(
      (items) => {
        if (!closed) setOffers(items)
      },
      () => {
        if (!closed) setOffers({})
      },
    )
    return () => {
      closed = true
    }
  }, [visible, expanded, store, enabled])

  async function buy(product: Product) {
    if (busy || order) return
    setBusy(true)
    setNotice('')
    try {
      if (store && testing) {
        const id = await beginTest({ store: store.id, productId: product.id })
        setOrder({ product, id })
        setBusy(false)
      } else if (store) {
        const offer = offers?.[product.id]
        if (!offer) return events.cancel()
        const account = await prepare({ productId: product.id, store: store.id })
        await store.buy(product, offer, account, events)
      } else {
        await openCheckout((await open({ productId: product.id })).url)
        setBusy(false)
      }
    } catch {
      setNotice(
        es ? 'No se pudo completar la compra.' : 'Couldn’t complete checkout. Please try again.',
      )
      setBusy(false)
      await refresh()
    }
  }

  async function completeTest() {
    if (busy || !order) return
    setBusy(true)
    setNotice('')
    try {
      if ('end' in order) await endTest({})
      else await confirmTest({ id: order.id })
      setOrder(undefined)
      await refresh()
      setNotice(
        'end' in order
          ? es
            ? 'Suscripción de prueba finalizada.'
            : 'Test subscription ended.'
          : es
            ? 'Compra de prueba completada.'
            : 'Test purchase complete.',
      )
    } catch {
      // Keep the order ID for retries, including a lost confirmation response.
      setNotice(
        es
          ? 'No se pudo completar la prueba. Vuelve a intentarlo.'
          : 'Couldn’t complete the test. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function manage(restore: boolean) {
    setBusy(true)
    setNotice('')
    try {
      if (testing && restore) {
        // The signed-in Autumn customer already holds these grants. Restoring
        // a simulated order must never issue new credits.
        const restored = await refresh()
        setNotice(
          restored?.plan
            ? es
              ? 'Suscripción restaurada.'
              : 'Subscription restored.'
            : es
              ? 'No hay una suscripción activa.'
              : 'No active subscription to restore.',
        )
        return
      }
      if (store && restore) {
        await store.restore(events)
        setNotice(es ? 'Compras revisadas.' : 'Checked for purchases.')
      } else if (store) await store.manage()
      else await openCheckout((await open({})).url)
      await refresh()
    } catch {
      setNotice(
        es
          ? 'No se pudo abrir la tienda.'
          : restore
            ? 'Couldn’t restore purchases.'
            : 'Couldn’t open subscription management.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (!visible) return null
  if (failed)
    return (
      <Button className="payment-retry" onClick={refresh}>
        {es ? 'Pagos no disponibles. Reintentar' : 'Payments unavailable. Retry'}
      </Button>
    )
  if (!status) return <span role="status">{es ? 'Cargando…' : 'Loading balance…'}</span>
  const plan = subscriptions.find((item) => item.id === status.plan)
  const ready = (item: Product) => !store || testing || (enabled && !!offers?.[item.id])
  const price = (item: Product) => (enabled && offers?.[item.id]?.price) || '$' + item.dollars
  const canManage = store ? status.source === store.id : status.source === 'web'
  const credits = (count: number) => count.toLocaleString() + (es ? ' créditos' : ' credits')

  return (
    <div className="payments">
      <Button
        className="payment-summary"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        <span className="payment-label">
          <strong>{plan?.name ?? (es ? 'Planes y créditos' : 'Plans & credits')}</strong>
          <span className="payment-caption">
            {credits(status.credits)}
            {testing
              ? es
                ? ' · Tienda de prueba'
                : ' · Test Store'
              : status.sandbox
                ? ' · Sandbox'
                : ''}
          </span>
        </span>
        <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </Button>
      {expanded && (
        <>
          {testing && (
            <span className="payment-caption">
              {es
                ? 'Compras simuladas sin cargos reales.'
                : 'Simulated purchases. No real charges.'}
            </span>
          )}
          {store && status.sandbox && enabled && (
            <span className="payment-caption">
              {store.id === 'google'
                ? es
                  ? 'Usa una cuenta de prueba y una tarjeta de prueba de Google Play para evitar cargos reales.'
                  : 'Use a Play license tester account and a test card to avoid real charges.'
                : es
                  ? 'Usa TestFlight o una cuenta de prueba de Apple.'
                  : 'Use TestFlight or an Apple sandbox account.'}
            </span>
          )}
          {plan === legacyPlan && (
            <span className="payment-caption">
              {es ? 'Plan anterior · ' : 'Legacy plan · '}
              {credits(legacyPlan.credits)}
              {es ? '/mes' : '/mo'}
            </span>
          )}
          {plan !== legacyPlan &&
            plans.map((item) => (
              <Button
                key={item.id}
                className="payment-plan"
                disabled={busy || !!plan || !ready(item)}
                onClick={() => buy(item)}
              >
                <span className="payment-label">
                  <strong>
                    {item.name}
                    {plan === item ? (es ? ' · Actual' : ' · Current') : ''}
                  </strong>
                  <span className="payment-caption">{credits(item.credits)}</span>
                </span>
                <strong>
                  {price(item)}
                  {es ? '/mes' : '/mo'}
                </strong>
              </Button>
            ))}
          {plan && (
            <>
              <strong>{es ? 'Recargar créditos' : 'Top up credits'}</strong>
              <div className="payment-amounts">
                {topups.map((item) => (
                  <Button
                    key={item.id}
                    aria-pressed={selected === item}
                    className={selected === item ? 'payment-chosen' : 'payment-amount'}
                    disabled={busy || !ready(item)}
                    onClick={() => setSelected(item)}
                  >
                    {price(item)}
                  </Button>
                ))}
              </div>
              <Button
                className="payment-buy"
                disabled={busy || !ready(selected)}
                onClick={() => buy(selected)}
              >
                {es ? 'Añadir ' : 'Add '}
                {credits(selected.credits)} · {price(selected)}
              </Button>
              {status.source === 'test' && plan !== legacyPlan ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setNotice('')
                    setOrder({ product: plan, end: true })
                  }}
                >
                  {es ? 'Finalizar suscripción de prueba' : 'End test subscription'}
                </Button>
              ) : canManage ? (
                <Button disabled={busy} onClick={() => manage(false)}>
                  {es ? 'Gestionar suscripción' : 'Manage subscription'}
                </Button>
              ) : (
                <span className="payment-caption">
                  {es ? 'Gestiona tu suscripción en ' : 'Manage this subscription on '}
                  {status.source === 'web'
                    ? es
                      ? 'la web'
                      : 'the web'
                    : status.source === 'apple'
                      ? 'App Store'
                      : 'Google Play'}
                  .
                </span>
              )}
            </>
          )}
          {store && !testing && (!enabled || (offers && !plan && !plans.some(ready))) && (
            <span role="status">
              {es ? 'Tienda no disponible.' : 'Store purchases unavailable.'}
            </span>
          )}
          {store && (
            <Button disabled={busy || (!enabled && !testing)} onClick={() => manage(true)}>
              {es ? 'Restaurar compras' : 'Restore purchases'}
            </Button>
          )}
          {!store && (
            <Button disabled={busy} onClick={refresh}>
              Refresh balance
            </Button>
          )}
          {order ? (
            <TestStore
              order={order}
              es={es}
              busy={busy}
              error={notice}
              confirm={completeTest}
              close={(declined) => {
                setOrder(undefined)
                setNotice(declined ? (es ? 'Compra rechazada.' : 'Test purchase declined.') : '')
              }}
            />
          ) : (
            notice && <span role="status">{notice}</span>
          )}
        </>
      )}
    </div>
  )
}
