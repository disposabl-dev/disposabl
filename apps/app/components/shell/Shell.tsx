// App frame shared by every route (mounted by routes/_layout.tsx and
// routes/_layout.web.tsx): public header chrome over the routed screen.
// Pure chrome + Slot children for S1 — no Convex/auth providers yet (the
// backend chat slice owns those); later slices add workspace chrome here.
//
// Keyboard avoidance is kept from the removed sandboxer Shell (see
// 2193c0b^:apps/app/components/Shell.tsx): the root frame is padded by the
// on-screen keyboard's height, bound through `motion`, so the composer,
// login fields, and message list shrink to the visible area above the
// keyboard and the show/hide animation tracks in the renderer without
// re-rendering on every frame.

import type { ReactNode } from 'react'
import { Link, useKeyboardValues, usePathname } from 'one'
import { TOKENS } from '../../lib/tokens'
import { DisposablMark } from '../brand/DisposablMark'
import { AppUpdater } from '../updates/AppUpdater'

const pageStyle = {
  colorScheme: 'light dark',
  color: TOKENS.ink,
  backgroundColor: TOKENS.paper,
  boxSizing: 'border-box',
  fontFamily: 'system-ui',
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
} satisfies One.CSSProperties

const headerStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
  borderBottom: `1px solid ${TOKENS.line}`,
  paddingLeft: 16,
  paddingRight: 16,
  paddingBottom: 10,
  // Safe area: clear the status bar / notch / Dynamic Island.
  paddingTop: 'env(safe-area-inset-top, 0px)',
} satisfies One.CSSProperties

const brandLinkStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
  color: 'inherit',
  textDecoration: 'none',
  fontSize: 15,
  fontWeight: 700,
  lineHeight: '22px',
} satisfies One.CSSProperties

const navStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 4,
} satisfies One.CSSProperties

const rightGroupStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  marginLeft: 'auto',
} satisfies One.CSSProperties

const signInLinkStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  borderRadius: 999,
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
  textDecoration: 'none',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  paddingTop: 6,
  paddingBottom: 6,
  paddingLeft: 14,
  paddingRight: 14,
} satisfies One.CSSProperties

function navLinkStyle(active: boolean): One.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 999,
    color: active ? TOKENS.ink : TOKENS.muted,
    textDecoration: 'none',
    fontSize: 14,
    fontWeight: active ? 700 : 500,
    lineHeight: '20px',
    paddingTop: 6,
    paddingBottom: 6,
    paddingLeft: 10,
    paddingRight: 10,
  }
}

const NAV_LINKS = [
  { href: '/pricing', label: 'Pricing' },
  { href: '/downloads', label: 'Downloads' },
  { href: '/changelog', label: 'Changelog' },
  { href: '/apps', label: 'Apps' },
  { href: '/guides', label: 'Guides' },
] as const

const contentStyle = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  width: '100%',
} satisfies One.CSSProperties

export default function Shell({ children }: { children: ReactNode }) {
  const { height: keyboardHeight } = useKeyboardValues()
  const pathname = usePathname()

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`)

  return (
    <main style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
      <header style={headerStyle}>
        <Link href="/" style={brandLinkStyle}>
          <DisposablMark size={24} />
          <span>Disposabl</span>
        </Link>
        <nav aria-label="Primary" style={navStyle}>
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              aria-current={isActive(link.href) ? 'page' : undefined}
              style={navLinkStyle(isActive(link.href))}
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <div style={rightGroupStyle}>
          <Link
            href="/settings"
            aria-current={isActive('/settings') ? 'page' : undefined}
            style={navLinkStyle(isActive('/settings'))}
          >
            Settings
          </Link>
          <Link
            href="/sign-in"
            aria-current={isActive('/sign-in') ? 'page' : undefined}
            style={signInLinkStyle}
          >
            Sign in
          </Link>
        </div>
      </header>
      <div style={contentStyle}>{children}</div>
      {/* App updater (S12): renders null unless One.Updates reports an
          available update (never on web/debug builds).
          WIRING: mount BackendStatusDialog here too once a live()
          connection source exists (preview wake / prod-down detection). */}
      <AppUpdater />
    </main>
  )
}
