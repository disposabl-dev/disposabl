import { Link } from 'one'
import { openExternalUrl } from '../../lib/native'
import type { PlatformKey } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { DisposablMark } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'

const SHOWCASE_PLATFORMS: ReadonlyArray<{ key: PlatformKey; label: string }> = [
  { key: 'web', label: 'Web' },
  { key: 'ios', label: 'iOS' },
  { key: 'android', label: 'Android' },
  { key: 'macos', label: 'Mac' },
  { key: 'mcp', label: 'MCP' },
  { key: 'api', label: 'API' },
  { key: 'cli', label: 'CLI' },
  { key: 'sdk', label: 'SDK' },
]

const HIGHLIGHTS: ReadonlyArray<{
  icon: 'chat' | 'split' | 'device-install'
  title: string
  body: string
}> = [
  {
    icon: 'chat',
    title: 'Prompt once, ship everywhere',
    body: 'Describe an app, game, or AI agent and generate native iOS, Android, Mac, Web, and MCP builds.',
  },
  {
    icon: 'split',
    title: 'Live previews & proofs',
    body: 'Every change deploys an automatic web preview with side-by-side before/after video proofs.',
  },
  {
    icon: 'device-install',
    title: 'Easy distribution for everyone',
    body: 'Ship via TestFlight ($99/yr) or Google Play ($25), install free with Disposabl Mac or AppDrop, or share direct IPA/APK & QR links.',
  },
]

export function LandingPage({
  canSignIn,
  onOpenStudio,
  onSignIn,
}: {
  canSignIn: boolean
  onOpenStudio: () => void
  onSignIn: () => void
}) {
  const { value: scheme, set: setScheme } = useAppScheme()
  const isDark = scheme === 'dark'

  return (
    <div className="ds-root ds-landing">
      <header className="ds-landing-nav">
        <div className="ds-landing-nav-inner">
          <div className="ds-row" style={{ gap: 9 }}>
            <DisposablMark size={24} />
            <span
              style={{
                fontSize: 15.5,
                fontWeight: 700,
                letterSpacing: '-0.025em',
                color: 'var(--ds-ink)',
              }}
            >
              Disposabl
            </span>
          </div>

          <nav aria-label="Landing navigation" className="ds-landing-links">
            <div className="ds-landing-nav-text-links">
              <Link href="/pricing" className="ds-landing-link">
                Pricing
              </Link>
              <Link href="/downloads" className="ds-landing-link">
                Downloads
              </Link>
              <a href="/changelog" className="ds-landing-link">
                Changelog
              </a>
            </div>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              onClick={() => setScheme(isDark ? 'light' : 'dark')}
              style={{ width: 34, height: 34, minWidth: 34, minHeight: 34 }}
            >
              <Glyph name={isDark ? 'sun' : 'moon'} size={15} />
            </button>
            {canSignIn ? (
              <button
                type="button"
                className="ds-btn ds-secondary-pill ds-pill-sm"
                onClick={onSignIn}
              >
                <span>Sign in</span>
              </button>
            ) : null}
            <button
              type="button"
              className="ds-btn ds-primary-pill ds-pill-sm"
              onClick={onOpenStudio}
            >
              <span>Open Studio</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="ds-landing-main">
        <section className="ds-landing-hero" aria-label="Introduction">
          <span className="ds-landing-eyebrow">Native Apps · Games · AI Agents</span>
          <h1 className="ds-landing-h1">Make your own software.</h1>
          <p className="ds-landing-lead">
            Turn one prompt into real native apps for Web, iPhone, Android, and Mac — complete with
            live previews, video proofs, and one-tap distribution.
          </p>

          <div className="ds-landing-cta-row">
            <button
              type="button"
              className="ds-btn ds-primary-pill"
              onClick={canSignIn ? onSignIn : onOpenStudio}
              style={{ minHeight: 46, padding: '0 22px', fontSize: 15, gap: 8 }}
            >
              <span>{canSignIn ? 'Sign in to build' : 'Start building'}</span>
              <Glyph name="chevron-right" size={15} />
            </button>
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              onClick={onOpenStudio}
              style={{ minHeight: 46, padding: '0 20px', fontSize: 15, gap: 8 }}
            >
              <Glyph name="apps" size={15} />
              <span>Explore Studio</span>
            </button>
          </div>

          <div className="ds-landing-plat-strip" aria-label="Supported platforms">
            {SHOWCASE_PLATFORMS.map((p) => (
              <span key={p.key} className="ds-landing-plat-pill">
                <PlatformIcon platform={p.key} size={14} />
                <span>{p.label}</span>
              </span>
            ))}
          </div>
        </section>

        <section className="ds-landing-grid" aria-label="How Disposabl works">
          {HIGHLIGHTS.map((item) => (
            <div key={item.title} className="ds-landing-card">
              <div className="ds-landing-card-icon">
                <Glyph name={item.icon} size={18} />
              </div>
              <h2 className="ds-landing-card-title">{item.title}</h2>
              <p className="ds-landing-card-body">{item.body}</p>
            </div>
          ))}
        </section>
      </main>

      <footer className="ds-landing-footer">
        <div className="ds-landing-footer-inner">
          <span style={{ fontSize: 12.5, color: 'var(--ds-ink-muted)' }}>
            Disposabl · Own your GitHub repo and Convex backend.
          </span>
          <div className="ds-row" style={{ gap: 14, flexWrap: 'wrap' }}>
            <Link href="/downloads" className="ds-landing-link">
              Mac App
            </Link>
            <a href="/changelog" className="ds-landing-link">
              Changelog
            </a>
            <button
              type="button"
              className="ds-btn ds-landing-link"
              onClick={() => void openExternalUrl('/legal/privacy')}
              style={{ padding: 0, minHeight: 24 }}
            >
              Privacy
            </button>
            <button
              type="button"
              className="ds-btn ds-landing-link"
              onClick={() => void openExternalUrl('/legal/terms-of-use')}
              style={{ padding: 0, minHeight: 24 }}
            >
              Terms
            </button>
          </div>
        </div>
      </footer>
    </div>
  )
}
