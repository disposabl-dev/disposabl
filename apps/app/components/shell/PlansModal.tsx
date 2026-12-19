import { Payments } from '@disposabl/kit/client/payments'
import { plans, topups } from '@disposabl/kit/payments'
import { One } from 'one'
import * as UI from 'one/ui'
import { Glyph } from '../design/Icons'
import { useWorkspace } from './WorkspaceContext'

export function PlansModal() {
  const { plansModalOpen, setPlansModalOpen, isAuthenticated, onOpenLogin } = useWorkspace()

  if (!plansModalOpen) return null

  const handleSignIn = () => {
    setPlansModalOpen(false)
    if (onOpenLogin) {
      onOpenLogin()
    } else if (One.platform === 'web') {
      void One.Linking.open('/sign-in')
    }
  }

  return (
    <UI.Dialog.Root open onOpenChange={setPlansModalOpen}>
      <UI.Dialog.Backdrop className="ds-dialog-backdrop" />
      <UI.Dialog.Viewport className="ds-dialog-viewport">
        <UI.Dialog.Popup className="ds-dialog-popup" aria-label="Plans and credits">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Glyph name="credit" size={18} color="var(--ds-ink-secondary)" />
              <UI.Dialog.Title
                style={{ margin: 0, fontSize: 17, fontWeight: 680, letterSpacing: '-0.02em' }}
              >
                Plans &amp; Credits
              </UI.Dialog.Title>
            </div>
            <UI.Dialog.Close className="ds-btn ds-icon-circle-sm" aria-label="Close">
              <Glyph name="close" size={16} />
            </UI.Dialog.Close>
          </div>

          {isAuthenticated ? (
            <Payments defaultExpanded />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                  gap: 10,
                }}
              >
                {plans.map((plan) => {
                  const isPro = plan.id === 'disposabl_factory'
                  return (
                    <div
                      key={plan.id}
                      style={{
                        padding: 16,
                        borderRadius: 16,
                        backgroundColor: 'var(--ds-surface-2)',
                        border: isPro ? '1.5px solid var(--ds-ink)' : '1px solid var(--ds-border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <strong style={{ fontSize: 15, letterSpacing: '-0.015em' }}>
                          {plan.name}
                        </strong>
                        {isPro ? (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 650,
                              padding: '2px 7px',
                              borderRadius: 999,
                              backgroundColor: 'var(--ds-inverse)',
                              color: 'var(--ds-inverse-ink)',
                            }}
                          >
                            13× cr
                          </span>
                        ) : null}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                        <span
                          style={{
                            fontSize: 26,
                            fontWeight: 750,
                            letterSpacing: '-0.03em',
                            lineHeight: 1.05,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          ${plan.dollars}
                        </span>
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 550,
                            color: 'var(--ds-ink-muted)',
                          }}
                        >
                          /mo
                        </span>
                      </div>

                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          fontVariantNumeric: 'tabular-nums',
                          color: 'var(--ds-ink-secondary)',
                        }}
                      >
                        {plan.credits.toLocaleString()} cr/mo
                      </div>
                    </div>
                  )
                })}
              </div>

              {topups.map((pack) => (
                <div
                  key={pack.id}
                  style={{
                    padding: '14px 16px',
                    borderRadius: 16,
                    backgroundColor: 'var(--ds-surface-2)',
                    border: '1px solid var(--ds-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                    <strong style={{ fontSize: 15, letterSpacing: '-0.015em' }}>Top-Up</strong>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--ds-ink-secondary)',
                      }}
                    >
                      {pack.credits.toLocaleString()} cr
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 3 }}>
                    <strong
                      style={{
                        fontSize: 20,
                        fontWeight: 750,
                        letterSpacing: '-0.02em',
                        fontVariantNumeric: 'tabular-nums',
                      }}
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
        </UI.Dialog.Popup>
      </UI.Dialog.Viewport>
    </UI.Dialog.Root>
  )
}
