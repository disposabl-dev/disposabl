import {
  openExternalUrl,
  PaymentsProvider,
  usePayments,
  usePaymentsSession,
  usePaymentStatus,
  type PaymentsApi,
  type PaymentsSession,
} from '@disposabl/kit/client/payments'
import { useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { catalog, isSubscription, plans, topups, type Product } from '../../../../payments'
import { createStore } from '../../generated/store'
import { DisposablMark } from '../design/Brand'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { TestStoreDialog } from './TestStoreDialog'

export { usePaymentsSession, usePaymentStatus }

export const disposablStore = createStore(catalog)

export const disposablPaymentsApi: PaymentsApi = {
  current: api.payments.current,
  open: api.payments.open,
  prepare: api.payments.prepare,
  sync: api.payments.sync,
  testStore: {
    begin: api.testStore.begin,
    confirm: api.testStore.confirm,
    endSubscription: api.testStore.endSubscription,
  } as unknown as PaymentsApi['testStore'],
}

function PaymentsTestStoreOverlay() {
  const session = usePaymentsSession()
  if (!session?.testOrder) return null
  return (
    <TestStoreDialog
      order={session.testOrder}
      busy={session.busy}
      error={session.notice}
      onClose={session.cancelTestOrder}
      onConfirm={() => void session.confirmTestOrder()}
    />
  )
}

export function DisposablPaymentsProvider({
  enabled = true,
  children,
}: {
  enabled?: boolean
  children: ReactNode
}) {
  return (
    <PaymentsProvider
      api={disposablPaymentsApi}
      catalog={catalog}
      store={disposablStore}
      enabled={enabled}
    >
      {children}
      <PaymentsTestStoreOverlay />
    </PaymentsProvider>
  )
}

function PaymentsPanelContent({
  session,
  defaultExpanded = true,
  site,
}: {
  session: PaymentsSession
  defaultExpanded?: boolean
  site?: string
}) {
  const {
    status,
    offers,
    storeEnabled,
    testing,
    failed,
    notice,
    busy,
    refresh,
    buy,
    manage,
    restore,
  } = session
  const [expanded, setExpanded] = useState(defaultExpanded)
  const store = disposablStore

  const activePlan = plans.find((p) => p.id === status?.plan) ?? null
  const storeUnavailable = !!store && !storeEnabled && !testing
  const pricesLoading = !!store && storeEnabled && offers === undefined

  const priceLabel = (product: Product) => {
    const suffix = isSubscription(product) ? '/mo' : ''
    if (store && storeEnabled) {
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

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/40 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Credits</span>
            <span className="text-2xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
              {status ? Math.floor(status.credits).toLocaleString() : failed ? '—' : '…'}
            </span>
          </div>
          {(activePlan || (status?.sandbox && status?.source === 'test')) && (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {activePlan ? <Badge variant="secondary">{activePlan.name}</Badge> : null}
              {status?.sandbox && status?.source === 'test' ? (
                <Badge variant="outline">Test mode</Badge>
              ) : null}
            </div>
          )}
        </div>

        {showBalanceActions && (
          <div className="flex flex-wrap items-center gap-2">
            {!defaultExpanded && (
              <Button variant="outline" size="sm" onClick={() => setExpanded((v) => !v)}>
                {expanded ? 'Hide' : 'Plans'}
              </Button>
            )}
            {activePlan && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void manage()}>
                {status?.source === 'test' ? 'End test plan' : 'Manage plan'}
              </Button>
            )}
            {failed && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh()}>
                Retry
              </Button>
            )}
          </div>
        )}
      </div>

      {notice && (
        <p
          role="status"
          className="m-0 rounded-lg border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-foreground"
        >
          {notice}
        </p>
      )}

      {expanded && (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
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
              const offerMissing = !!store && storeEnabled && !offers?.[plan.id]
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
                  className={`flex flex-col justify-between gap-3 rounded-xl border p-4 ${
                    isFeatured
                      ? 'border-brand/40 bg-card'
                      : isCurrent
                        ? 'border-foreground/30 bg-card'
                        : 'border-border bg-card'
                  }`}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <DisposablMark size={16} />
                        <strong className="text-sm font-semibold text-card-foreground">
                          {plan.name}
                        </strong>
                        {isCurrent ? (
                          <Badge variant="secondary" className="text-[11px]">
                            Current
                          </Badge>
                        ) : isFeatured ? (
                          <Badge
                            variant="outline"
                            className="border-brand/40 text-[11px] text-brand"
                          >
                            Popular
                          </Badge>
                        ) : null}
                      </div>
                      <span className="text-sm font-semibold text-card-foreground tabular-nums">
                        {priceLabel(plan)}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {plan.credits.toLocaleString()} credits / mo
                    </span>
                  </div>

                  <Button
                    variant={isFeatured && !isCurrent ? 'default' : 'outline'}
                    size="sm"
                    className={
                      isFeatured && !isCurrent
                        ? 'w-full border-transparent bg-brand text-brand-foreground hover:opacity-90'
                        : 'w-full'
                    }
                    disabled={disabled}
                    onClick={() => void buy(plan)}
                  >
                    {isCurrent ? 'Current' : activePlan ? 'Switch' : 'Choose'}
                  </Button>
                </div>
              )
            })}
          </div>

          {topups.map((pack) => {
            const offerMissing = !!store && storeEnabled && !offers?.[pack.id]
            const disabled = busy || storeUnavailable || pricesLoading || offerMissing
            return (
              <div
                key={pack.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3"
              >
                <div className="flex flex-col gap-0.5">
                  <strong className="text-sm font-semibold text-card-foreground">Top-Up</strong>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {pack.credits.toLocaleString()} credits
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => void buy(pack)}
                >
                  Buy {priceLabel(pack)}
                </Button>
              </div>
            )
          })}

          {storeUnavailable && (
            <p className="m-0 text-center text-xs text-muted-foreground">
              In-app purchases unavailable in this build.
            </p>
          )}

          {store && (
            <div className="flex flex-col items-center gap-2 pt-1 text-center">
              {storeEnabled && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void restore()}>
                  Restore purchases
                </Button>
              )}
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                Auto-renews monthly unless canceled 24h before renewal in store account settings.
              </p>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Button
                  variant="link"
                  size="sm"
                  className="min-h-11 px-1.5 text-[11px] text-muted-foreground sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
                  onClick={() => openLegal('/legal/terms-of-use')}
                >
                  Terms of Use
                </Button>
                <span>·</span>
                <Button
                  variant="link"
                  size="sm"
                  className="min-h-11 px-1.5 text-[11px] text-muted-foreground sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
                  onClick={() => openLegal('/legal/privacy')}
                >
                  Privacy Policy
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function StandalonePaymentsPanel({
  defaultExpanded = true,
  site,
}: {
  defaultExpanded?: boolean
  site?: string
}) {
  const session = usePayments({
    api: disposablPaymentsApi,
    catalog,
    store: disposablStore,
  })
  return (
    <>
      <PaymentsPanelContent session={session} defaultExpanded={defaultExpanded} site={site} />
      {session.testOrder ? (
        <TestStoreDialog
          order={session.testOrder}
          busy={session.busy}
          error={session.notice}
          onClose={session.cancelTestOrder}
          onConfirm={() => void session.confirmTestOrder()}
        />
      ) : null}
    </>
  )
}

export function PaymentsPanel({
  defaultExpanded = true,
  site,
}: {
  defaultExpanded?: boolean
  site?: string
}) {
  const existing = usePaymentsSession()
  if (existing) {
    return <PaymentsPanelContent session={existing} defaultExpanded={defaultExpanded} site={site} />
  }
  return <StandalonePaymentsPanel defaultExpanded={defaultExpanded} site={site} />
}

export default PaymentsPanel
