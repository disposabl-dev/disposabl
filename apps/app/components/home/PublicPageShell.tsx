import './public-site.css'
import { Link } from 'one'
import type { ReactNode } from 'react'
import { DisposablMark } from '../design/Brand'

export type PublicPageId = 'landing' | 'pricing' | 'downloads' | 'changelog' | 'legal'

export function PublicPageShell({
  activePage,
  canSignIn = false,
  onOpenStudio,
  onSignIn,
  children,
}: {
  activePage: PublicPageId
  canSignIn?: boolean
  onOpenStudio?: () => void
  onSignIn?: () => void
  children: ReactNode
}) {
  return (
    <div className="ds-pub-site">
      <header className="ds-pub-header">
        <div className="ds-pub-header-inner">
          <Link href="/" className="ds-pub-brand" aria-label="Disposabl home">
            <DisposablMark size={24} />
            <span>Disposabl</span>
          </Link>

          <nav aria-label="Site navigation" className="ds-pub-nav">
            <div className="ds-pub-nav-links">
              <Link
                href="/pricing"
                className="ds-pub-nav-link"
                aria-current={activePage === 'pricing' ? 'page' : undefined}
              >
                Pricing
              </Link>
              <Link
                href="/downloads"
                className="ds-pub-nav-link"
                aria-current={activePage === 'downloads' ? 'page' : undefined}
              >
                Downloads
              </Link>
              <a
                href="/changelog"
                className="ds-pub-nav-link"
                aria-current={activePage === 'changelog' ? 'page' : undefined}
              >
                Changelog
              </a>
            </div>

            {canSignIn && onSignIn ? (
              <button type="button" className="ds-pub-pill-secondary" onClick={onSignIn}>
                <span>Sign in</span>
              </button>
            ) : null}

            {onOpenStudio ? (
              <button type="button" className="ds-pub-pill-primary" onClick={onOpenStudio}>
                <span>Open Studio</span>
              </button>
            ) : (
              <Link href="/?tab=chat" className="ds-pub-pill-primary">
                <span>Open Studio</span>
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main className="ds-pub-main">{children}</main>

      <footer className="ds-pub-footer">
        <div className="ds-pub-footer-inner">
          <span style={{ fontSize: 13, color: 'light-dark(#71717a, #71717a)' }}>Disposabl</span>
          <div className="ds-pub-footer-links">
            <Link href="/pricing" className="ds-pub-nav-link">
              Pricing
            </Link>
            <Link href="/downloads" className="ds-pub-nav-link">
              Downloads
            </Link>
            <a href="/changelog" className="ds-pub-nav-link">
              Changelog
            </a>
            <a href="/legal/privacy" className="ds-pub-nav-link">
              Privacy
            </a>
            <a href="/legal/terms-of-use" className="ds-pub-nav-link">
              Terms
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
