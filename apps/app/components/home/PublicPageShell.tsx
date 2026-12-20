import '../design/tokens.css'
import './public-site.css'
import { hasBlog, hasDocs } from '@disposabl/kit/content'
import { apiEnabled } from '@disposabl/kit/features'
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
              {hasDocs ? (
                <a href="/docs" className="ds-pub-nav-link">
                  Docs
                </a>
              ) : null}
              {hasBlog ? (
                <a href="/blog" className="ds-pub-nav-link">
                  Blog
                </a>
              ) : null}
              {apiEnabled ? (
                <a href="/openapi" className="ds-pub-nav-link">
                  API
                </a>
              ) : null}
            </div>

            {canSignIn && onSignIn ? (
              <button type="button" className="ds-pub-nav-btn" onClick={onSignIn}>
                Sign in
              </button>
            ) : null}

            {onOpenStudio ? (
              <button type="button" className="ds-pub-studio-btn" onClick={onOpenStudio}>
                Open Studio
              </button>
            ) : (
              <Link href="/?tab=chat" className="ds-pub-studio-btn">
                Open Studio
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main className="ds-pub-main">{children}</main>

      <footer className="ds-pub-footer">
        <div className="ds-pub-footer-inner">
          <span className="ds-pub-footer-brand">Disposabl</span>
          <div className="ds-pub-footer-links">
            <Link href="/downloads" className="ds-pub-nav-link">
              Get the apps
            </Link>
            <Link href="/pricing" className="ds-pub-nav-link">
              Pricing
            </Link>
            <a href="/changelog" className="ds-pub-nav-link">
              Changelog
            </a>
            {hasDocs ? (
              <a href="/docs" className="ds-pub-nav-link">
                Docs
              </a>
            ) : null}
            {hasBlog ? (
              <a href="/blog" className="ds-pub-nav-link">
                Blog
              </a>
            ) : null}
            {apiEnabled ? (
              <a href="/openapi" className="ds-pub-nav-link">
                API
              </a>
            ) : null}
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
