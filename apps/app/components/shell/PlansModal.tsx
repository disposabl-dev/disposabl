import { cn } from '@disposabl/kit/client/ui/utils'
import { platform, useRouter } from 'one'
import { Dialog } from 'one/ui'
import { lazy, Suspense } from 'react'
import { plans, topups } from '../../../../payments'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { LocalFreeCallout } from '../payments/LocalFreeCallout'
import { ModalClose } from '../ui/modal-close'
import { useWorkspace } from './WorkspaceContext'

const LazyPayments = lazy(() => import('../payments/PaymentsPanel'))

export function PlansModal() {
  const { plansModalOpen, setPlansModalOpen, isAuthenticated, onOpenLogin } = useWorkspace()
  const router = useRouter()
  if (!plansModalOpen) return null
  const maxDollars = Math.max(...plans.map((p) => p.dollars))

  return (
    <Dialog.Root open presentation="adaptive" onOpenChange={setPlansModalOpen}>
      <Dialog.Viewport>
        <Dialog.Backdrop className="fixed inset-0 bg-[light-dark(rgba(16,26,50,0.34),rgba(0,0,0,0.72))]" />
        <Dialog.Popup
          className="relative z-[62] flex max-h-[86dvh] w-[min(520px,calc(100%-32px))] flex-col gap-4 overflow-y-auto rounded-2xl border border-ds-border-strong bg-ds-surface p-5 text-ds-ink shadow-ds-lg box-border data-[presentation=sheet]:max-h-[88dvh] data-[presentation=sheet]:w-full data-[presentation=sheet]:max-w-[560px] data-[presentation=sheet]:overflow-y-auto data-[presentation=sheet]:rounded-t-3xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:border-x-0 data-[presentation=sheet]:border-b-0 data-[presentation=sheet]:pb-[calc(24px+env(safe-area-inset-bottom,0px))]"
          aria-label="Plans and credits"
        >
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />
              <Dialog.Title className="m-0 text-lg font-semibold tracking-normal">
                Plans & credits
              </Dialog.Title>
            </div>
            <ModalClose onClose={() => setPlansModalOpen(false)} label="Close" />
          </div>

          {isAuthenticated ? (
            <Suspense fallback={null}>
              <LazyPayments defaultExpanded />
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

              <button
                type="button"
                className="mt-1 inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border-0 bg-ds-coral px-4 font-sans text-[13px] font-medium text-ds-accent-ink select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-accent-hover active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
                onClick={() => {
                  setPlansModalOpen(false)
                  if (onOpenLogin) onOpenLogin()
                  else if (platform === 'web') router.push('/login')
                }}
              >
                <span>Sign in</span>
              </button>

              <LocalFreeCallout variant="bordered" />
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
