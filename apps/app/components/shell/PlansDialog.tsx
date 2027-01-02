import { cn } from '@disposabl/kit/client/ui/utils'
import { platform, useRouter } from 'one'
import { lazy, Suspense } from 'react'
import { plans, topups } from '../../../../payments'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { LocalFreeCallout } from '../payments/LocalFreeCallout'
import { ModalShell } from '../shared/ModalShell'
import { app, paymentsEnabled } from '../../lib/features'

const LazyPayments = lazy(() => import('../payments/PaymentsPanel'))

export function PlansDialog(p: {
  open: boolean
  onOpenChange: (open: boolean) => void
  signedIn?: boolean
  site?: string
  onOpenLogin?: () => void
}) {
  const router = useRouter()
  if (!p.open) return null
  const mobile = platform === 'ios' || platform === 'android'
  const maxDollars = Math.max(...plans.map((p) => p.dollars))

  return (
    <ModalShell
      open={p.open}
      onOpenChange={p.onOpenChange}
      ariaLabel="Plans and credits"
      title="Plans & credits"
      leading={<Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />}
      scrollable={mobile}
      tall={mobile}
    >
      {p.signedIn && paymentsEnabled ? (
        <Suspense fallback={null}>
          <LazyPayments defaultExpanded site={p.site} />
        </Suspense>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(190px,100%),1fr))] gap-2.5">
            {plans.map((plan) => {
              const featured = plans.length > 1 && plan.dollars === maxDollars
              return (
                <div
                  key={plan.id}
                  className={cn(
                    'flex flex-col gap-2.5 rounded-2xl bg-ds-surface-2 p-4',
                    featured ? 'border-[1.5px] border-ds-ink' : 'border border-ds-border',
                  )}
                >
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-[7px]">
                      <DisposablMark size={17} />
                      <strong className="text-[15px] tracking-[-0.015em]">{plan.name}</strong>
                    </div>
                    {featured && (
                      <span className="rounded-md bg-ds-inverse px-2 py-0.5 text-xs font-medium text-ds-inverse-ink">
                        Popular
                      </span>
                    )}
                  </div>
                  <div className="flex items-baseline gap-0.5">
                    <span className="text-[28px] leading-none font-medium tracking-[-0.02em] tabular-nums">
                      ${plan.dollars}
                    </span>
                    <span className="text-[13px] font-medium text-ds-ink-muted">/mo</span>
                  </div>
                  <div className="text-[13px] font-semibold tabular-nums text-ds-ink-secondary">
                    {plan.credits.toLocaleString()} credits / mo
                  </div>
                </div>
              )
            })}
          </div>

          {topups.map((pack) => (
            <div
              key={pack.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-ds-border bg-ds-surface-2 px-4 py-3.5"
            >
              <div className="flex items-baseline gap-2.5">
                <strong className="text-[15px] font-medium">Credit pack</strong>
                <span className="text-[13px] font-medium tabular-nums text-ds-ink-secondary">
                  {pack.credits.toLocaleString()} credits
                </span>
              </div>
              <div className="flex items-baseline gap-1">
                <strong className="text-xl font-medium tabular-nums">${pack.dollars}</strong>
                <span className="text-xs font-normal text-ds-ink-muted">once</span>
              </div>
            </div>
          ))}

          {mobile && !p.onOpenLogin ? (
            <p className="m-0 text-center text-xs text-ds-ink-muted">
              Sign in with your {app.name} account to subscribe or top up credits.
            </p>
          ) : (
            <button
              type="button"
              className="mt-1 inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-0 bg-ds-coral px-4 font-sans text-[13px] font-medium text-ds-accent-ink select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-accent-hover active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              onClick={() => {
                p.onOpenChange(false)
                if (mobile && p.onOpenLogin) setTimeout(p.onOpenLogin, 120)
                else if (p.onOpenLogin) p.onOpenLogin()
                else if (platform === 'web') router.push('/login')
              }}
            >
              <span>{mobile ? 'Sign in to subscribe or top up' : 'Sign in'}</span>
            </button>
          )}

          {!mobile && <LocalFreeCallout variant="bordered" />}
        </div>
      )}
    </ModalShell>
  )
}
