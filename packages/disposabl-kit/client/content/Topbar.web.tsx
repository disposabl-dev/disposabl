import './content.web.css'
import type { ReactNode } from 'react'
import { AppLogo } from '../AppLogo'

export function SearchIcon({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx={11} cy={11} r={7} />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

export function ContentTopbar({
  appName,
  badge,
  extraBadges,
  narrow = false,
  onMenuToggle,
  menuLabel,
  center,
  actions,
}: {
  appName: string
  badge: string
  extraBadges?: ReactNode
  narrow?: boolean
  onMenuToggle?: () => void
  menuLabel?: string
  center?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="kc-topbar">
      <div className={`kc-topbar-inner${narrow ? ' kc-topbar-narrow' : ''}`}>
        <div className="kc-topbar-left">
          {onMenuToggle ? (
            <button
              type="button"
              className="kc-menu-btn"
              aria-label={menuLabel || 'Toggle navigation'}
              onClick={onMenuToggle}
            >
              <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
          ) : null}
          <a href="/" className="kc-brand">
            <AppLogo size={24} />
            <span>{appName}</span>
          </a>
          <span className="kc-badge kc-hide-mobile">{badge}</span>
          {extraBadges}
        </div>
        {center}
        <div className="kc-topbar-right">{actions}</div>
      </div>
    </header>
  )
}
