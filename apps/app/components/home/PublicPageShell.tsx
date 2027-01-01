import { Link } from 'one'
import { useEffect, useState, type ReactNode } from 'react'
import { hasBlog, hasDocs } from '../../content.generated'
import { apiEnabled } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { Glyph } from '../design/Icons'

export type PublicPageId =
  'landing' | 'start' | 'showcase' | 'pricing' | 'downloads' | 'changelog' | 'legal'

export const PUB_HERO_CLASS = 'flex flex-col items-center text-center gap-4'
export const PUB_H1_CLASS =
  'm-0 max-w-[18ch] font-display text-[clamp(36px,5.4vw,56px)] font-medium tracking-[-0.025em] leading-[1.06] text-balance wrap-anywhere text-ds-ink'
export const PUB_SUBTITLE_CLASS =
  'm-0 text-[clamp(16px,1.9vw,18px)] leading-[1.55] font-normal text-ds-ink-secondary max-w-[48ch] text-balance'
export const PUB_ACCENT_CTA_CLASS =
  'inline-flex flex-row items-center justify-center gap-2 min-h-11 px-5 rounded-[10px] border-0 bg-ds-accent text-ds-accent-ink font-sans text-[15px] font-medium no-underline whitespace-nowrap cursor-pointer transition-colors duration-[140ms] ease-ds hover:bg-ds-accent-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
export const PUB_SECONDARY_CTA_CLASS =
  'inline-flex flex-row items-center justify-center gap-2 min-h-11 px-5 rounded-[10px] border border-ds-border-strong bg-transparent text-ds-ink font-sans text-[15px] font-medium no-underline whitespace-nowrap cursor-pointer transition-colors duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
export const PUB_NAV_LINK_CLASS =
  'inline-flex flex-row items-center justify-center min-w-11 min-h-11 min-[720px]:min-w-9 min-[720px]:min-h-9 px-1.5 border-0 bg-transparent no-underline whitespace-nowrap font-sans text-sm font-normal text-ds-ink-muted cursor-pointer transition-colors duration-[140ms] ease-ds hover:text-ds-ink aria-[current=page]:text-ds-ink aria-[current=page]:font-medium motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const STUDIO_BTN =
  'inline-flex flex-row items-center justify-center min-h-11 px-3.5 min-[720px]:min-h-9 min-[720px]:px-4 rounded-lg border border-ds-border-strong bg-ds-surface text-ds-ink font-sans text-[13px] min-[720px]:text-sm font-medium no-underline whitespace-nowrap cursor-pointer transition-[background-color,border-color] duration-[140ms] ease-ds hover:bg-ds-hover motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const MOBILE_LINK =
  'flex items-center min-h-11 no-underline text-[15px] font-medium text-ds-ink-secondary bg-transparent border-0 border-b border-ds-border last:border-b-0 text-start cursor-pointer aria-[current=page]:text-ds-ink aria-[current=page]:font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

const LEGAL_LINKS = [
  ['/legal/privacy', 'Privacy'],
  ['/legal/terms-of-use', 'Terms'],
  ['/legal/delete-account', 'Delete Account'],
  ['/legal/support', 'Support'],
] as const

type NavItem = { href: string; label: string; page?: PublicPageId; internal?: boolean }
const NAV_ITEMS: readonly NavItem[] = [
  { href: '/showcase', label: 'Showcase', page: 'showcase', internal: true },
  { href: '/pricing', label: 'Pricing', page: 'pricing', internal: true },
  { href: '/downloads', label: 'Downloads', page: 'downloads', internal: true },
  { href: '/changelog', label: 'Changelog', page: 'changelog' },
  ...(hasDocs ? [{ href: '/docs', label: 'Docs' }] : []),
  ...(hasBlog ? [{ href: '/blog', label: 'Blog' }] : []),
  ...(apiEnabled ? [{ href: '/openapi', label: 'API' }] : []),
]

const NavLink = ({
  item,
  active,
  className,
  onClick,
}: {
  item: NavItem
  active?: boolean
  className: string
  onClick?: () => void
}) =>
  item.internal ? (
    <Link
      href={item.href as '/showcase' | '/pricing' | '/downloads'}
      className={className}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {item.label}
    </Link>
  ) : (
    <a
      href={item.href}
      className={className}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {item.label}
    </a>
  )

export const PublicHero = ({
  title,
  subtitle,
  ariaLabel,
  children,
}: {
  title: string
  subtitle: string
  ariaLabel?: string
  children?: ReactNode
}) => (
  <section className={PUB_HERO_CLASS} aria-label={ariaLabel}>
    <h1 className={PUB_H1_CLASS}>{title}</h1>
    <p className={PUB_SUBTITLE_CLASS}>{subtitle}</p>
    {children}
  </section>
)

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
  const closeMenu = () => setMenuOpen(false)
  useEffect(() => {
    if (!menuOpen || typeof window === 'undefined') return
    const onKeyDown = (e: Event) => {
      if ((e as { key?: string }).key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])
  const cta = (cls: string, close?: boolean) =>
    isSignedIn && onBackToStudio ? (
      <button
        type="button"
        className={cls}
        onClick={() => {
          if (close) closeMenu()
          onBackToStudio()
        }}
      >
        Back to Chat
      </button>
    ) : !close && canSignIn && onSignIn ? (
      <button type="button" className={cls} onClick={onSignIn}>
        Sign in
      </button>
    ) : (
      <a href="/login" className={cls} onClick={close ? closeMenu : undefined}>
        Sign in
      </a>
    )

  return (
    <div className="ds-pub-site box-border flex min-h-dvh flex-col bg-ds-bg-editorial font-sans text-ds-ink">
      <header className="sticky top-0 z-30 border-b border-ds-border bg-ds-bg-editorial">
        <div className="mx-auto flex min-h-14 w-full max-w-[1040px] flex-row items-center justify-between gap-2 px-3 py-2.5 min-[720px]:min-h-[60px] min-[720px]:gap-4 min-[720px]:px-6 min-[720px]:py-3">
          <Link
            href="/"
            className="inline-flex min-h-11 min-w-0 max-w-full items-center gap-2 text-[15px] font-semibold tracking-normal text-ds-ink no-underline min-[720px]:min-h-9 min-[720px]:text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
            aria-label="Disposabl home"
          >
            <DisposablMark size={24} />
            <span>Disposabl</span>
          </Link>

          <nav
            aria-label="Site navigation"
            className="flex min-w-0 shrink-0 flex-row items-center gap-2 min-[720px]:gap-3"
          >
            <div className="mr-2 hidden flex-row items-center gap-5 min-[720px]:inline-flex">
              {NAV_ITEMS.map((item) => (
                <NavLink
                  key={item.href}
                  item={item}
                  active={item.page === activePage}
                  className={PUB_NAV_LINK_CLASS}
                />
              ))}
            </div>
            {cta(STUDIO_BTN)}
            <button
              type="button"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-ds-border bg-ds-surface text-ds-ink transition-[background-color,border-color] duration-[140ms] ease-ds hover:border-ds-border-strong hover:bg-ds-hover motion-reduce:transition-none min-[720px]:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
              aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Glyph name={menuOpen ? 'close' : 'menu'} size={18} />
            </button>
          </nav>
        </div>

        {menuOpen ? (
          <div
            className="flex flex-col border-t border-ds-border bg-ds-bg-editorial px-6 pt-2 pb-4 min-[720px]:hidden"
            role="navigation"
            aria-label="Mobile navigation"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.href}
                item={item}
                active={item.page === activePage}
                className={MOBILE_LINK}
                onClick={closeMenu}
              />
            ))}
            {cta(MOBILE_LINK, true)}
          </div>
        ) : null}
      </header>

      <main className="mx-auto flex w-full max-w-[1040px] min-w-0 flex-1 flex-col gap-8 px-5 pt-10 pb-16 md:gap-10 md:px-6 md:pt-14 md:pb-20">
        {children}
      </main>

      <footer className="border-t border-ds-border bg-ds-bg-editorial">
        <div className="mx-auto flex w-full max-w-[1040px] flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-5">
          <span className="text-sm font-medium text-ds-ink-muted">Disposabl</span>
          <div className="flex max-w-full flex-row flex-wrap items-center gap-x-4 gap-y-1">
            {NAV_ITEMS.map((item) => (
              <NavLink key={item.href} item={item} className={PUB_NAV_LINK_CLASS} />
            ))}
            {LEGAL_LINKS.map(([href, label]) => (
              <a key={href} href={href} className={PUB_NAV_LINK_CLASS}>
                {label}
              </a>
            ))}
          </div>
        </div>
      </footer>
    </div>
  )
}
