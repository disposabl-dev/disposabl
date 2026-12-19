import './welcome.css'
import { useReducedMotion, useSystemScheme, useWindowSize } from 'one'
import { Button } from 'one/ui'
import { useEffect, useState } from 'react'
import { project } from '../../features'
import { AppLogo } from '../AppLogo'
import chef from './pocket-chef.jpg'
import drift from './neon-drift.jpg'
import inbox from './inbox-zero.jpg'
import studio from './pulse-studio.jpg'
import scout from './codebase-scout.jpg'

const SLIDES = [
  [chef, 'Pocket Chef', 'Make your own software'],
  [drift, 'Neon Drift', 'Build games for every screen'],
  [inbox, 'Inbox Zero', 'Run AI agents on autopilot'],
  [studio, 'Pulse Studio', 'Craft apps that feel native'],
  [scout, 'Codebase Scout', 'Ship apps, games & AI agents'],
] as const

/**
 * macOS & desktop native splash welcome screen with primary "Continue" login action
 * and subtle "Explore demo" fallback, matching Disposabl's pure-black/white aesthetic.
 */
export function DesktopWelcome({
  onContinue,
  onExplore,
  paused,
}: {
  onContinue: () => void
  onExplore: () => void
  paused?: boolean
}) {
  const scheme = useSystemScheme()
  const reduced = useReducedMotion()
  const { width, height } = useWindowSize()
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (paused || reduced) return
    const timer = setInterval(() => setIndex((i) => (i + 1) % SLIDES.length), 4400)
    return () => clearInterval(timer)
  }, [paused, reduced])

  const [image, name, headline] = SLIDES[index]!
  const cardWidth = Math.round(Math.min(Math.max(width * 0.56, 420), 680))
  const cardHeight = Math.round(Math.min(Math.max(height * 0.48, 240), cardWidth * 0.58))

  return (
    <div
      className={'welcome mobile-' + scheme}
      style={{
        width: '100%',
        height: '100vh',
        padding: '22px 28px 28px',
        boxSizing: 'border-box',
      }}
    >
      <header className="welcome-header" style={{ maxWidth: 960, padding: 0 }}>
        <Button className="welcome-brand" aria-label={project.name} onClick={onExplore}>
          <AppLogo size={26} />
          <strong>{project.name}</strong>
        </Button>
      </header>

      <div className="welcome-stage">
        <h1>{headline}</h1>
        <Button
          className="welcome-card"
          aria-label={name}
          onClick={() => setIndex((i) => (i + 1) % SLIDES.length)}
          style={{ width: cardWidth, height: cardHeight }}
        >
          <img src={image} alt={name} />
        </Button>
        <div style={{ display: 'flex', flexDirection: 'row', gap: 6 }} aria-hidden="true">
          {SLIDES.map(([, label], i) => (
            <span
              key={label}
              style={{
                width: i === index ? 18 : 6,
                height: 6,
                borderRadius: 999,
                backgroundColor: 'var(--app-foreground)',
                opacity: i === index ? 0.9 : 0.25,
              }}
            />
          ))}
        </div>
      </div>

      <div className="welcome-footer" style={{ maxWidth: 320 }}>
        <Button
          className="welcome-continue"
          onClick={onContinue}
          style={{ borderRadius: 999, minHeight: 48 }}
        >
          <span>Continue</span>
          <svg
            width={15}
            height={15}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </Button>
        <Button className="welcome-explore" onClick={onExplore}>
          Explore demo
        </Button>
      </div>
    </div>
  )
}
