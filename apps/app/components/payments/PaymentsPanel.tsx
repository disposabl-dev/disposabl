import {
  openExternalUrl,
  PaymentsProvider,
  usePayments,
  usePaymentsSession,
  usePaymentStatus,
  type PaymentsApi,
  type PaymentsSession,
} from '@disposabl/kit/client/payments'
import { useQuery } from 'convex/react'
import { useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { catalog, isSubscription, plans, topups, type Product } from '../../../../payments'
import { createStore } from '../../generated/store'
import { roundCredits } from '../../lib/types'
import { DisposablMark } from '../design/Brand'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { RollingNumber } from '../ui/rolling-number'

export { usePaymentsSession, usePaymentStatus }

export const disposablStore = createStore(catalog)

export const disposablPaymentsApi: PaymentsApi = {
  current: api.billing.current,
  open: api.payments.open,
  prepare: api.payments.prepare,
  sync: api.payments.sync,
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
    offersLoading,
    offersFailed,
    storeEnabled,
    failed,
    notice,
    busy,
    pendingProductId,
    refresh,
    reloadOffers,
    buy,
    manage,
    restore,
  } = session
  const [expanded, setExpanded] = useState(defaultExpanded)
  const reactiveBalance = useQuery(api.billing.liveBalance, {})
  const store = disposablStore

  const displayCredits =
    reactiveBalance !== undefined && reactiveBalance !== null
      ? roundCredits(reactiveBalance.credits)
      : status
        ? roundCredits(status.credits)
        : null
  const effectivePlanId =
    reactiveBalance !== undefined && reactiveBalance !== null && reactiveBalance.plan !== undefined
      ? reactiveBalance.plan
      : (status?.plan ?? null)
  const effectiveSource =
    reactiveBalance !== undefined &&
    reactiveBalance !== null &&
    reactiveBalance.source !== undefined
      ? reactiveBalance.source
      : (status?.source ?? null)

  const activePlan = plans.find((p) => p.id === effectivePlanId) ?? null
  const storeUnavailable = !!store && !!status && !storeEnabled
  const pricesLoading =
    !!store &&
    ((!status && !failed) ||
      (storeEnabled && (offersLoading || offers === undefined) && !offersFailed))

  const priceLabel = (product: Product) => {
    const suffix = isSubscription(product) ? '/mo' : ''
    if (store) {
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
      <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Credits</span>
            <span className="text-2xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
              {displayCredits !== null ? (
                <RollingNumber value={displayCredits} format={(v) => v.toLocaleString()} />
              ) : failed ? (
                '—'
              ) : (
                '…'
              )}
            </span>
          </div>
          {activePlan ? (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Badge variant="secondary">{activePlan.name}</Badge>
            </div>
          ) : null}
        </div>

        {showBalanceActions && (
          <div className="flex flex-wrap items-center gap-2">
            {!defaultExpanded && (
              <Button variant="outline" size="sm" onClick={() => setExpanded((v) => !v)}>
                {expanded ? 'Hide' : 'Plans'}
              </Button>
            )}
            {activePlan && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !status?.plan}
                onClick={() => void manage()}
              >
                Manage plan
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

      {store && storeEnabled && offersFailed && !offers && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
          <span className="text-xs text-muted-foreground">Couldn’t load store prices.</span>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || offersLoading}
            onClick={() => void reloadOffers()}
          >
            Retry
          </Button>
        </div>
      )}

      {expanded && (
        <div className="flex flex-col gap-3">
          <div className="divide-y divide-border overflow-hidden rounded-xl bg-muted/40">
            {plans.map((plan) => {
              const isCurrent = effectivePlanId === plan.id
              const isPending = pendingProductId === plan.id
              const isFeatured =
                plans.length > 1 && plan.dollars === Math.max(...plans.map((p) => p.dollars))
              const otherStoreActive =
                !!activePlan &&
                !!effectiveSource &&
                (store ? effectiveSource !== store.id : effectiveSource !== 'web')
              const disabled =
                busy ||
                !status ||
                isCurrent ||
                otherStoreActive ||
                storeUnavailable ||
                pricesLoading

              return (
                <div key={plan.id} className="flex flex-col gap-3 p-4">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <DisposablMark size={16} />
                        <strong className="text-sm font-semibold text-foreground">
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
                      <span className="text-sm font-semibold text-foreground tabular-nums">
                        {pricesLoading ? '…' : priceLabel(plan)}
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
                    {isCurrent
                      ? 'Current'
                      : isPending
                        ? store
                          ? 'Connecting to store…'
                          : 'Opening checkout…'
                        : activePlan
                          ? 'Switch'
                          : 'Choose'}
                  </Button>
                </div>
              )
            })}

            {topups.map((pack) => {
              const isPending = pendingProductId === pack.id
              const disabled = busy || !status || storeUnavailable || pricesLoading
              const price = priceLabel(pack)
              return (
                <div key={pack.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="flex flex-col gap-0.5">
                    <strong className="text-sm font-semibold text-foreground">Top-Up</strong>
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
                    {isPending
                      ? store
                        ? 'Connecting…'
                        : 'Opening…'
                      : pricesLoading
                        ? 'Loading…'
                        : price === '—'
                          ? 'Buy'
                          : `Buy ${price}`}
                  </Button>
                </div>
              )
            })}
          </div>

          {storeUnavailable && (
            <p className="m-0 text-center text-xs text-muted-foreground">
              In-app purchases unavailable in this build.
            </p>
          )}

          {store && (
            <div className="flex flex-col items-center gap-2 pt-1 text-center">
              {storeEnabled && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => void restore()}
                >
                  Restore purchases
                </Button>
              )}
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                Auto-renews monthly unless canceled 24h before renewal in store account settings.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                <Button
                  variant="link"
                  size="sm"
                  className="min-h-11 px-1.5 text-[11px] text-muted-foreground"
                  onClick={() => openLegal('/legal/terms-of-use')}
                >
                  Terms of Use
                </Button>
                <span>·</span>
                <Button
                  variant="link"
                  size="sm"
                  className="min-h-11 px-1.5 text-[11px] text-muted-foreground"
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
  return <PaymentsPanelContent session={session} defaultExpanded={defaultExpanded} site={site} />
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
