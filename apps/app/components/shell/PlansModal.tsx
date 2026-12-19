import { plans, topups } from '@disposabl/kit/payments'
import { platform } from 'one'
import { Dialog } from 'one/ui'
import { lazy, Suspense } from 'react'
import { openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from './WorkspaceContext'

const LazyPayments = lazy(() =>
  import('@disposabl/kit/client/payments').then((m) => ({ default: m.Payments })),
)

export function PlansModal() {
  const { plansModalOpen, setPlansModalOpen, isAuthenticated, onOpenLogin } = useWorkspace()
  if (!plansModalOpen) return null

  const handleSignIn = () => {
    setPlansModalOpen(false)
    if (onOpenLogin) onOpenLogin()
    else if (platform === 'web') void openExternalUrl('/sign-in')
  }

  return (
    <Dialog.Root open onOpenChange={setPlansModalOpen}>
      <Dialog.Viewport className="ds-dialog-viewport">
        <Dialog.Backdrop className="ds-dialog-backdrop" />
        <Dialog.Popup className="ds-dialog-popup" aria-label="Plans and credits">
          <div className="ds-row-between">
            <div className="ds-row" style={{ gap: 10 }}>
              <Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />
              <Dialog.Title className="ds-modal-title" style={{ fontSize: 17 }}>
                {'Plans & Credits'}
              </Dialog.Title>
            </div>
            <Dialog.Close className="ds-btn ds-icon-circle-sm" aria-label="Close">
              <Glyph name="close" size={16} />
            </Dialog.Close>
          </div>

          {isAuthenticated ? (
            <Suspense fallback={null}>
              <LazyPayments defaultExpanded />
            </Suspense>
          ) : (
            <div className="ds-col" style={{ gap: 10 }}>
              <div className="ds-plans-grid">
                {plans.map((plan) => {
                  const isFeatured =
                    plans.length > 1 && plan.dollars === Math.max(...plans.map((p) => p.dollars))
                  return (
                    <div key={plan.id} className={`ds-plan-card${isFeatured ? ' is-pro' : ''}`}>
                      <div className="ds-row-between">
                        <strong style={{ fontSize: 15, letterSpacing: '-0.015em' }}>
                          {plan.name}
                        </strong>
                        {isFeatured ? <span className="ds-plan-tag">Popular</span> : null}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                        <span className="ds-plan-price">${plan.dollars}</span>
                        <span
                          style={{ fontSize: 13, fontWeight: 550, color: 'var(--ds-ink-muted)' }}
                        >
                          /mo
                        </span>
                      </div>
                      <div
                        className="ds-tabular"
                        style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink-secondary)' }}
                      >
                        {plan.credits.toLocaleString()} cr/mo
                      </div>
                    </div>
                  )
                })}
              </div>

              {topups.map((pack) => (
                <div key={pack.id} className="ds-modal-card" style={{ padding: '14px 16px' }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                    <strong style={{ fontSize: 15, letterSpacing: '-0.015em' }}>Top-Up</strong>
                    <span
                      className="ds-tabular"
                      style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-ink-secondary)' }}
                    >
                      {pack.credits.toLocaleString()} cr
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 3 }}>
                    <strong
                      className="ds-tabular"
                      style={{ fontSize: 20, fontWeight: 750, letterSpacing: '-0.02em' }}
                    >
                      ${pack.dollars}
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)', fontWeight: 550 }}>
                      once
                    </span>
                  </div>
                </div>
              ))}

              <button
                type="button"
                className="ds-btn ds-primary-pill"
                onClick={handleSignIn}
                style={{ width: '100%', minHeight: 42, marginTop: 4, borderRadius: 12 }}
              >
                <span>Sign in</span>
              </button>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Root>
  )
}
