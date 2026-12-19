import { useState } from 'react'
import { hapticImpact, hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { useWorkspace } from '../shell/WorkspaceContext'

/**
 * Zero-dropoff guided setup for the 3 prerequisites of a Disposabl software factory:
 *   1. GitHub  — own every line of code (free account, 1 tap)
 *   2. Convex  — instant database & auth backend (free tier, 1 tap)
 *   3. Credits — $5/mo (750 cr), $49/mo (10k cr), or $5 top-up anytime
 *
 * Automatically hides once all 3 are ready.
 */
export function FactorySetupCard({ compact = false }: { compact?: boolean }) {
  const { isAuthenticated, connections, connectProvider, credits, openPlans, showToast } =
    useWorkspace()
  const [busyProvider, setBusyProvider] = useState<'github' | 'convex' | null>(null)

  if (!isAuthenticated) return null

  const githubReady = Boolean(connections.github)
  const convexReady = Boolean(connections.convex)
  const creditsReady = credits === null || credits > 0
  const completedCount = Number(githubReady) + Number(convexReady) + Number(creditsReady)

  if (completedCount === 3) return null

  const nextStep = !githubReady ? 'github' : !convexReady ? 'convex' : 'credits'

  const handleConnect = async (provider: 'github' | 'convex') => {
    if (busyProvider) return
    hapticImpact('light')
    setBusyProvider(provider)
    try {
      const flow = await connectProvider(provider)
      if (flow?.url) {
        await openExternalUrl(flow.url)
      } else {
        showToast(`Couldn't start ${provider === 'github' ? 'GitHub' : 'Convex'} sign-in`, 'error')
      }
    } catch {
      showToast(`Couldn't connect ${provider === 'github' ? 'GitHub' : 'Convex'}`, 'error')
    } finally {
      setBusyProvider(null)
    }
  }

  const steps = [
    {
      id: 'github' as const,
      icon: 'github' as const,
      title: 'Connect GitHub',
      subtitle: 'Free · Save and own every line of code',
      done: githubReady,
      actionLabel: busyProvider === 'github' ? 'Opening…' : 'Connect',
      onAction: () => void handleConnect('github'),
    },
    {
      id: 'convex' as const,
      icon: 'convex' as const,
      title: 'Connect Convex',
      subtitle: 'Free · Instant database, login & live backend',
      done: convexReady,
      actionLabel: busyProvider === 'convex' ? 'Opening…' : 'Connect',
      onAction: () => void handleConnect('convex'),
    },
    {
      id: 'credits' as const,
      icon: 'credit' as const,
      title: 'Add credits',
      subtitle: '$5/mo (750 cr), $49/mo (10k cr), or $5 top-up',
      done: creditsReady,
      actionLabel: 'Choose plan',
      onAction: () => {
        hapticSelection()
        openPlans()
      },
    },
  ]

  return (
    <section
      aria-label="Finish factory setup"
      style={{
        borderRadius: 15,
        backgroundColor: 'var(--ds-surface)',
        border: '1px solid var(--ds-border-strong)',
        padding: compact ? '12px 13px' : '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 10 : 12,
      }}
    >
      {/* Header + 3-Segment Readiness Progress Bar */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <span
            style={{
              fontSize: 13.5,
              fontWeight: 650,
              letterSpacing: '-0.015em',
              color: 'var(--ds-ink)',
            }}
          >
            Ready your factory
          </span>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--ds-ink-muted)',
            }}
          >
            {completedCount}/3 ready
          </span>
        </div>

        <div
          aria-hidden="true"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}
        >
          {steps.map((s) => (
            <span
              key={s.id}
              style={{
                height: 3,
                borderRadius: 999,
                backgroundColor: s.done ? 'var(--ds-inverse)' : 'var(--ds-surface-3)',
              }}
            />
          ))}
        </div>
      </div>

      {/* Plain-English 3-Step Checklist */}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {steps.map((step, index) => {
          const isNext = !step.done && step.id === nextStep
          return (
            <div
              key={step.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                paddingBlock: compact ? 8 : 10,
                borderTop: index === 0 ? 'none' : '1px solid var(--ds-border)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 9,
                    backgroundColor: step.done ? 'var(--ds-emerald-soft)' : 'var(--ds-surface-2)',
                    color: step.done ? 'var(--ds-emerald)' : 'var(--ds-ink)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Glyph name={step.done ? 'check' : step.icon} size={14.5} />
                </span>
                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span
                    style={{
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: step.done ? 'var(--ds-ink-muted)' : 'var(--ds-ink)',
                    }}
                  >
                    {step.title}
                  </span>
                  {!compact || !step.done ? (
                    <span
                      style={{
                        fontSize: 11.5,
                        color: 'var(--ds-ink-muted)',
                        lineHeight: 1.35,
                      }}
                    >
                      {step.subtitle}
                    </span>
                  ) : null}
                </div>
              </div>

              {step.done ? (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--ds-emerald)',
                    flexShrink: 0,
                  }}
                >
                  Ready
                </span>
              ) : (
                <button
                  type="button"
                  className={isNext ? 'ds-btn ds-primary-pill' : 'ds-btn ds-secondary-pill'}
                  disabled={busyProvider !== null}
                  onClick={step.onAction}
                  style={{
                    minHeight: 30,
                    padding: '0 11px',
                    borderRadius: 8,
                    fontSize: 12,
                    flexShrink: 0,
                  }}
                >
                  {step.actionLabel}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
