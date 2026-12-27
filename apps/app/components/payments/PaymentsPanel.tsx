import {
  openExternalUrl,
  PaymentsProvider,
  usePayments,
  usePaymentsSession,
  usePaymentStatus,
  type PaymentsApi,
  type PaymentsSession,
} from '@disposabl/kit/client/payments'
import { Badge, Button, RollingNumber } from '@disposabl/kit/client/ui'
import { useState, type ReactNode } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { catalog, isSubscription, plans, topups, type Product } from '../../../../payments'
import { createStore } from '../../generated/store'
import { useRefreshOnSpend } from '../../lib/workspaceData'
import { DisposablMark } from '../design/Brand'
import { AlertBox, BRAND_BTN } from '../shared/SettingRow'
import { CreditBreakdown } from './CreditBreakdown'

export { usePaymentsSession, usePaymentStatus }
export const disposablStore = createStore(catalog)
export const disposablPaymentsApi: PaymentsApi = {
  current: api.payments.current,
  open: api.payments.open,
  prepare: api.payments.prepare,
  sync: api.payments.sync,
}

const LEGAL = [
  ['/legal/terms-of-use', 'Terms of Use'],
  ['/legal/privacy', 'Privacy Policy'],
] as const

function SyncPaymentsOnSpend({ enabled }: { enabled: boolean }) {
  const session = usePaymentsSession()
  useRefreshOnSpend(() => session?.refresh(), enabled && Boolean(session))
  return null
}

export const DisposablPaymentsProvider = ({
  enabled = true,
  children,
}: {
  enabled?: boolean
  children: ReactNode
}) => (
  <PaymentsProvider
    api={disposablPaymentsApi}
    catalog={catalog}
    store={disposablStore}
    enabled={enabled}
  >
    <SyncPaymentsOnSpend enabled={enabled} />
    {children}
  </PaymentsProvider>
)

type PanelProps = { defaultExpanded?: boolean; site?: string }
function PaymentsPanelContent({
  session: s,
  defaultExpanded = true,
  site,
}: PanelProps & { session: PaymentsSession }) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const store = disposablStore
  const activePlan = plans.find((p) => p.id === s.status?.plan) ?? null
  const storeOff = !!store && !!s.status && !s.storeEnabled
  const loading =
    !!store &&
    ((!s.status && !s.failed) ||
      (s.storeEnabled && (s.offersLoading || s.offers === undefined) && !s.offersFailed))
  const maxDollars = plans.length > 1 ? Math.max(...plans.map((p) => p.dollars)) : -1
  const otherStore =
    !!activePlan &&
    !!s.status?.source &&
    (store ? s.status.source !== store.id : s.status.source !== 'web')
  const priceOf = (p: Product) => {
    const suf = isSubscription(p) ? '/mo' : ''
    return store
      ? s.offers?.[p.id]?.price
        ? s.offers[p.id]!.price + suf
        : '—'
      : `$${p.dollars}${suf}`
  }
  const btn = (lbl: string, onClick: () => void, disabled = false) => (
    <Button key={lbl} variant="outline" size="sm" disabled={disabled} onClick={onClick}>
      {lbl}
    </Button>
  )

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Credits</span>
            <span className="text-2xl leading-tight font-semibold tracking-tight text-foreground tabular-nums">
              {s.status ? (
                <RollingNumber
                  value={Math.round(Math.max(0, s.status.credits))}
                  format={(v) => v.toLocaleString()}
                />
              ) : s.failed ? (
                '—'
              ) : (
                '…'
              )}
            </span>
          </div>
          {activePlan ? <Badge variant="secondary">{activePlan.name}</Badge> : null}
        </div>
        {!defaultExpanded || activePlan || s.failed ? (
          <div className="flex flex-wrap items-center gap-2">
            {!defaultExpanded
              ? btn(expanded ? 'Hide' : 'Plans', () => setExpanded((v) => !v))
              : null}
            {activePlan ? btn('Manage plan', () => void s.manage(), s.busy) : null}
            {s.failed ? btn('Retry', () => void s.refresh(), s.busy) : null}
          </div>
        ) : null}
      </div>

      <CreditBreakdown />

      {s.notice ? (
        <AlertBox tone="muted" role="status" className="rounded-lg py-2 text-foreground">
          {s.notice}
        </AlertBox>
      ) : null}

      {store && s.storeEnabled && s.offersFailed && !s.offers ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2">
          <span className="text-xs text-muted-foreground">Couldn’t load store prices.</span>
          {btn('Retry', () => void s.reloadOffers(), s.busy || s.offersLoading)}
        </div>
      ) : null}

      {expanded ? (
        <div className="flex flex-col gap-3">
          <div className="divide-y divide-border overflow-hidden rounded-xl bg-muted/40">
            {plans.map((plan) => {
              const cur = s.status?.plan === plan.id
              const feat = plan.dollars === maxDollars
              const pend = s.pendingProductId === plan.id
              return (
                <div key={plan.id} className="flex flex-col gap-3 p-4">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <DisposablMark size={16} />
                        <strong className="text-sm font-semibold text-foreground">
                          {plan.name}
                        </strong>
                        {cur ? (
                          <Badge variant="secondary" className="text-[11px]">
                            Current
                          </Badge>
                        ) : feat ? (
                          <Badge
                            variant="outline"
                            className="border-brand/40 text-[11px] text-brand"
                          >
                            Popular
                          </Badge>
                        ) : null}
                      </div>
                      <span className="text-sm font-semibold text-foreground tabular-nums">
                        {loading ? '…' : priceOf(plan)}
                      </span>
                    </div>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {plan.credits.toLocaleString()} credits / mo
                    </span>
                  </div>
                  <Button
                    variant={feat && !cur ? 'default' : 'outline'}
                    size="sm"
                    className={feat && !cur ? `w-full ${BRAND_BTN}` : 'w-full'}
                    disabled={s.busy || !s.status || cur || otherStore || storeOff || loading}
                    onClick={() => void s.buy(plan)}
                  >
                    {cur
                      ? 'Current'
                      : pend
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
              const price = priceOf(pack)
              const lbl =
                s.pendingProductId === pack.id
                  ? store
                    ? 'Connecting…'
                    : 'Opening…'
                  : loading
                    ? 'Loading…'
                    : price === '—'
                      ? 'Buy'
                      : `Buy ${price}`
              return (
                <div key={pack.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="flex flex-col gap-0.5">
                    <strong className="text-sm font-semibold text-foreground">Top-Up</strong>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {pack.credits.toLocaleString()} credits
                    </span>
                  </div>
                  {btn(lbl, () => void s.buy(pack), s.busy || !s.status || storeOff || loading)}
                </div>
              )
            })}
          </div>
          {storeOff ? (
            <p className="m-0 text-center text-xs text-muted-foreground">
              In-app purchases unavailable in this build.
            </p>
          ) : null}
          {store ? (
            <div className="flex flex-col items-center gap-2 pt-1 text-center">
              {s.storeEnabled ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11"
                  disabled={s.busy}
                  onClick={() => void s.restore()}
                >
                  Restore purchases
                </Button>
              ) : null}
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                Auto-renews monthly unless canceled 24h before renewal in store account settings.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                {LEGAL.map(([path, lbl], i) => (
                  <span key={path} className="inline-flex items-center gap-1.5">
                    {i > 0 ? <span>·</span> : null}
                    <Button
                      variant="link"
                      size="sm"
                      className="min-h-11 px-1.5 text-[11px] text-muted-foreground"
                      onClick={() =>
                        void openExternalUrl(
                          site ? new URL(path, site).href : `https://www.disposabl.dev${path}`,
                        ).catch(() => {})
                      }
                    >
                      {lbl}
                    </Button>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function StandalonePaymentsPanel(p: PanelProps) {
  const session = usePayments({ api: disposablPaymentsApi, catalog, store: disposablStore })
  useRefreshOnSpend(session.refresh, true)
  return <PaymentsPanelContent session={session} {...p} />
}

export function PaymentsPanel(p: PanelProps) {
  const existing = usePaymentsSession()
  return existing ? (
    <PaymentsPanelContent session={existing} {...p} />
  ) : (
    <StandalonePaymentsPanel {...p} />
  )
}
export default PaymentsPanel
