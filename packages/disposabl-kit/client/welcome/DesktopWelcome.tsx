import './welcome.css'
import { useSystemScheme, useWindowSize } from 'one'
import { Button } from 'one/ui'
import { useEffect, useState } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import { SHOWCASE_SLIDES, WelcomeShowcaseCard } from './WelcomeShowcase'

/**
 * macOS & desktop native splash welcome screen with primary "Continue" login action
 * and calm dual-polarity coded product previews.
 */
export function DesktopWelcome({
  onContinue,
  paused,
}: {
  onContinue: () => void
  paused?: boolean
}) {
  const scheme = useSystemScheme()
  const { width, height } = useWindowSize()
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (paused || typeof window === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') {
        setIndex((i) => (i + 1) % SHOWCASE_SLIDES.length)
      } else if (event.key === 'ArrowLeft') {
        setIndex((i) => (i - 1 + SHOWCASE_SLIDES.length) % SHOWCASE_SLIDES.length)
      } else if (event.key === 'Enter') {
        onContinue()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onContinue, paused])

  const slide = SHOWCASE_SLIDES[index]!
  const headline = 'Build native apps from one prompt'
  const cardWidth = Math.round(Math.min(Math.max(width * 0.52, 420), 600))
  const cardHeight = Math.round(Math.min(Math.max(height * 0.42, 260), 340))

  return (
    <div
      className={`welcome ds-desktop-surface mobile-${scheme}`}
      style={{
        width: '100%',
        height: '100vh',
        padding: '24px 32px 32px',
        boxSizing: 'border-box',
      }}
    >
      <header className="welcome-header" style={{ maxWidth: 960, padding: 0 }}>
        <div className="welcome-brand">
          <AppLogo size={24} />
          <strong>{project.name}</strong>
        </div>
      </header>

      <div className="welcome-stage" style={{ gap: 20 }}>
        <h1 style={{ maxWidth: 520, fontWeight: 500 }}>{headline}</h1>

        <div
          role="tablist"
          aria-label="Example apps"
          style={{
            display: 'inline-flex',
            flexDirection: 'row',
            gap: 4,
            padding: 4,
            borderRadius: 10,
            backgroundColor: 'var(--ds-surface-2, var(--bubble))',
            border: '1px solid var(--ds-border, var(--separator))',
          }}
        >
          {SHOWCASE_SLIDES.map((item, i) => {
            const active = i === index
            return (
              <Button
                key={item.id}
                role="tab"
                aria-selected={active}
                onClick={() => setIndex(i)}
                style={{
                  minHeight: 30,
                  padding: '0 12px',
                  borderRadius: 6,
                  fontSize: 13,
                  fontWeight: 500,
                  backgroundColor: active ? 'var(--ds-surface, var(--surface))' : 'transparent',
                  color: 'var(--ds-ink, var(--app-foreground))',
                  opacity: active ? 1 : 0.65,
                }}
              >
                {item.name}
              </Button>
            )
          })}
        </div>

        <div
          className="welcome-card"
          style={{
            width: cardWidth,
            height: cardHeight,
            borderRadius: 16,
            border: '1px solid var(--ds-border-strong, var(--separator))',
            backgroundColor: 'var(--ds-surface, var(--surface))',
            overflow: 'hidden',
          }}
        >
          <WelcomeShowcaseCard slide={slide} />
        </div>
      </div>

      <div className="welcome-footer" style={{ maxWidth: 320 }}>
        <Button
          className="welcome-continue"
          onClick={onContinue}
          style={{ borderRadius: 10, minHeight: 44 }}
        >
          <span>Continue</span>
          <svg
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </Button>
      </div>
    </div>
  )
}
