import '../design/tokens.css'
import './public-site.css'
import { hasBlog, hasDocs } from '../../content.generated'
import { apiEnabled } from '../../lib/features'
import { Link } from 'one'
import { useState, type ReactNode } from 'react'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'

export type PublicPageId = 'landing' | 'showcase' | 'pricing' | 'downloads' | 'changelog' | 'legal'

export function PublicPageShell({
  activePage,
  canSignIn = false,
  isSignedIn = false,
  onBackToStudio,
  onSignIn,
  children,
}: {
  activePage: PublicPageId
  canSignIn?: boolean
  isSignedIn?: boolean
  onBackToStudio?: () => void
  onSignIn?: () => void
  children: ReactNode
}) {
  const [menuOpen, setMenuOpen] = useState(false)

  const navItems = [
    { href: '/showcase', label: 'Showcase', active: activePage === 'showcase', internal: true },
    { href: '/pricing', label: 'Pricing', active: activePage === 'pricing', internal: true },
    { href: '/downloads', label: 'Downloads', active: activePage === 'downloads', internal: true },
    {
      href: '/changelog',
      label: 'Changelog',
      active: activePage === 'changelog',
      internal: false,
    },
    ...(hasDocs ? [{ href: '/docs', label: 'Docs', active: false, internal: false }] : []),
    ...(hasBlog ? [{ href: '/blog', label: 'Blog', active: false, internal: false }] : []),
    ...(apiEnabled ? [{ href: '/openapi', label: 'API', active: false, internal: false }] : []),
  ]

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
              {navItems.map((item) =>
                item.internal ? (
                  <Link
                    key={item.href}
                    href={item.href as '/showcase' | '/pricing' | '/downloads'}
                    className="ds-pub-nav-link"
                    aria-current={item.active ? 'page' : undefined}
                  >
                    {item.label}
                  </Link>
                ) : (
                  <a
                    key={item.href}
                    href={item.href}
                    className="ds-pub-nav-link"
                    aria-current={item.active ? 'page' : undefined}
                  >
                    {item.label}
                  </a>
                ),
              )}
            </div>

            {isSignedIn && onBackToStudio ? (
              <button type="button" className="ds-pub-studio-btn" onClick={onBackToStudio}>
                Back to Chat
              </button>
            ) : canSignIn && onSignIn ? (
              <button type="button" className="ds-pub-studio-btn" onClick={onSignIn}>
                Sign in
              </button>
            ) : (
              <a href="/login" className="ds-pub-studio-btn">
                Sign in
              </a>
            )}

            <button
              type="button"
              className="ds-pub-menu-btn"
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? (
                <Glyph name="close" size={18} />
              ) : (
                <svg
                  width={18}
                  height={18}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.65}
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              )}
            </button>
          </nav>
        </div>

        {menuOpen ? (
          <div className="ds-pub-mobile-menu" role="navigation" aria-label="Mobile navigation">
            {navItems.map((item) =>
              item.internal ? (
                <Link
                  key={item.href}
                  href={item.href as '/showcase' | '/pricing' | '/downloads'}
                  className="ds-pub-mobile-link"
                  aria-current={item.active ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.label}
                </Link>
              ) : (
                <a
                  key={item.href}
                  href={item.href}
                  className="ds-pub-mobile-link"
                  aria-current={item.active ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.label}
                </a>
              ),
            )}
            {isSignedIn && onBackToStudio ? (
              <button
                type="button"
                className="ds-pub-mobile-link"
                onClick={() => {
                  setMenuOpen(false)
                  onBackToStudio()
                }}
              >
                Back to Chat
              </button>
            ) : (
              <a href="/login" className="ds-pub-mobile-link" onClick={() => setMenuOpen(false)}>
                Sign in
              </a>
            )}
          </div>
        ) : null}
      </header>

      <main className="ds-pub-main">{children}</main>

      <footer className="ds-pub-footer">
        <div className="ds-pub-footer-inner">
          <span className="ds-pub-footer-brand">Disposabl</span>
          <div className="ds-pub-footer-links">
            <Link href="/showcase" className="ds-pub-nav-link">
              Showcase
            </Link>
            <Link href="/downloads" className="ds-pub-nav-link">
              Downloads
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
            <a href="/legal/delete-account" className="ds-pub-nav-link">
              Delete Account
            </a>
            <a href="/legal/support" className="ds-pub-nav-link">
              Support
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
