import { hasBlog, hasDocs } from '../../content.generated'
import { apiEnabled } from '../../lib/features'
import { Link } from 'one'
import { useState, type ReactNode } from 'react'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'

export type PublicPageId = 'landing' | 'showcase' | 'pricing' | 'downloads' | 'changelog' | 'legal'

export const PUB_HERO_CLASS = 'flex flex-col items-center text-center gap-4'
export const PUB_H1_CLASS =
  'm-0 max-w-[18ch] font-display text-[clamp(36px,5.4vw,56px)] font-medium tracking-[-0.025em] leading-[1.06] text-balance wrap-anywhere text-ds-ink'
export const PUB_SUBTITLE_CLASS =
  'm-0 text-[clamp(16px,1.9vw,18px)] leading-[1.55] font-normal text-ds-ink-secondary max-w-[48ch] text-balance'
export const PUB_ACCENT_CTA_CLASS =
  'inline-flex flex-row items-center justify-center gap-2 min-h-11 px-5 rounded-[10px] border-0 bg-ds-accent text-ds-accent-ink font-sans text-[15px] font-medium no-underline whitespace-nowrap cursor-pointer transition-transform duration-[140ms] ease-ds hover:bg-ds-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
export const PUB_SECONDARY_CTA_CLASS =
  'inline-flex flex-row items-center justify-center gap-2 min-h-11 px-5 rounded-[10px] border border-ds-border-strong bg-transparent text-ds-ink font-sans text-[15px] font-medium no-underline whitespace-nowrap cursor-pointer transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
export const PUB_NAV_LINK_CLASS =
  'inline-flex flex-row items-center justify-center min-w-9 min-h-9 px-1.5 border-0 bg-transparent no-underline whitespace-nowrap font-sans text-sm font-normal text-ds-ink-muted cursor-pointer transition-colors duration-[140ms] ease-ds hover:text-ds-ink aria-[current=page]:text-ds-ink aria-[current=page]:font-medium motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const PUB_STUDIO_BTN_CLASS =
  'inline-flex flex-row items-center justify-center min-h-9 px-2.5 min-[720px]:px-4 rounded-lg border border-ds-border-strong bg-ds-surface text-ds-ink font-sans text-[13px] min-[720px]:text-sm font-medium no-underline whitespace-nowrap cursor-pointer transition-[background-color,border-color] duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const PUB_MOBILE_LINK_CLASS =
  'flex items-center min-h-11 no-underline text-[15px] font-medium text-ds-ink-secondary bg-transparent border-0 border-b border-ds-border last:border-b-0 text-start cursor-pointer aria-[current=page]:text-ds-ink aria-[current=page]:font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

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
    <div className="ds-pub-site min-h-dvh flex flex-col bg-ds-bg-editorial text-ds-ink font-sans box-border">
      <header className="sticky top-0 z-30 bg-ds-bg-editorial border-b border-ds-border">
        <div className="w-full max-w-[1040px] min-h-14 mx-auto py-2.5 px-3 flex flex-row items-center justify-between gap-2 min-[720px]:min-h-[60px] min-[720px]:py-3 min-[720px]:px-6 min-[720px]:gap-4">
          <Link
            href="/"
            className="inline-flex flex-row items-center gap-2 min-h-9 min-w-0 max-w-full no-underline text-ds-ink font-semibold text-[15px] min-[720px]:text-base tracking-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
            aria-label="Disposabl home"
          >
            <DisposablMark size={24} />
            <span>Disposabl</span>
          </Link>

          <nav
            aria-label="Site navigation"
            className="flex flex-row items-center gap-2 min-[720px]:gap-3 min-w-0 shrink-0"
          >
            <div className="hidden min-[720px]:inline-flex flex-row items-center gap-5 mr-2">
              {navItems.map((item) =>
                item.internal ? (
                  <Link
                    key={item.href}
                    href={item.href as '/showcase' | '/pricing' | '/downloads'}
                    className={PUB_NAV_LINK_CLASS}
                    aria-current={item.active ? 'page' : undefined}
                  >
                    {item.label}
                  </Link>
                ) : (
                  <a
                    key={item.href}
                    href={item.href}
                    className={PUB_NAV_LINK_CLASS}
                    aria-current={item.active ? 'page' : undefined}
                  >
                    {item.label}
                  </a>
                ),
              )}
            </div>

            {isSignedIn && onBackToStudio ? (
              <button type="button" className={PUB_STUDIO_BTN_CLASS} onClick={onBackToStudio}>
                Back to Chat
              </button>
            ) : canSignIn && onSignIn ? (
              <button type="button" className={PUB_STUDIO_BTN_CLASS} onClick={onSignIn}>
                Sign in
              </button>
            ) : (
              <a href="/login" className={PUB_STUDIO_BTN_CLASS}>
                Sign in
              </a>
            )}

            <button
              type="button"
              className="inline-flex min-[720px]:hidden items-center justify-center w-9 h-9 shrink-0 rounded-lg border border-ds-border bg-ds-surface text-ds-ink cursor-pointer transition-[background-color,border-color] duration-[140ms] ease-ds hover:bg-ds-hover hover:border-ds-border-strong motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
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
          <div
            className="flex min-[720px]:hidden flex-col pt-2 px-6 pb-4 border-t border-ds-border bg-ds-bg-editorial"
            role="navigation"
            aria-label="Mobile navigation"
          >
            {navItems.map((item) =>
              item.internal ? (
                <Link
                  key={item.href}
                  href={item.href as '/showcase' | '/pricing' | '/downloads'}
                  className={PUB_MOBILE_LINK_CLASS}
                  aria-current={item.active ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.label}
                </Link>
              ) : (
                <a
                  key={item.href}
                  href={item.href}
                  className={PUB_MOBILE_LINK_CLASS}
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
                className={PUB_MOBILE_LINK_CLASS}
                onClick={() => {
                  setMenuOpen(false)
                  onBackToStudio()
                }}
              >
                Back to Chat
              </button>
            ) : (
              <a href="/login" className={PUB_MOBILE_LINK_CLASS} onClick={() => setMenuOpen(false)}>
                Sign in
              </a>
            )}
          </div>
        ) : null}
      </header>

      <main className="flex-1 w-full max-w-[1040px] min-w-0 mx-auto pt-10 px-5 pb-16 flex flex-col gap-8 md:pt-14 md:px-6 md:pb-20 md:gap-10">
        {children}
      </main>

      <footer className="border-t border-ds-border bg-ds-bg-editorial">
        <div className="w-full max-w-[1040px] mx-auto py-5 px-6 flex flex-row items-center justify-between flex-wrap gap-x-4 gap-y-2">
          <span className="text-sm font-medium text-ds-ink-muted">Disposabl</span>
          <div className="flex flex-row items-center flex-wrap gap-x-4 gap-y-1 max-w-full">
            <Link href="/showcase" className={PUB_NAV_LINK_CLASS}>
              Showcase
            </Link>
            <Link href="/downloads" className={PUB_NAV_LINK_CLASS}>
              Downloads
            </Link>
            <Link href="/pricing" className={PUB_NAV_LINK_CLASS}>
              Pricing
            </Link>
            <a href="/changelog" className={PUB_NAV_LINK_CLASS}>
              Changelog
            </a>
            {hasDocs ? (
              <a href="/docs" className={PUB_NAV_LINK_CLASS}>
                Docs
              </a>
            ) : null}
            {hasBlog ? (
              <a href="/blog" className={PUB_NAV_LINK_CLASS}>
                Blog
              </a>
            ) : null}
            {apiEnabled ? (
              <a href="/openapi" className={PUB_NAV_LINK_CLASS}>
                API
              </a>
            ) : null}
            <a href="/legal/privacy" className={PUB_NAV_LINK_CLASS}>
              Privacy
            </a>
            <a href="/legal/terms-of-use" className={PUB_NAV_LINK_CLASS}>
              Terms
            </a>
            <a href="/legal/delete-account" className={PUB_NAV_LINK_CLASS}>
              Delete Account
            </a>
            <a href="/legal/support" className={PUB_NAV_LINK_CLASS}>
              Support
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}
