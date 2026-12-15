import { One } from 'one'
import { useState } from 'react'
import type { TabId } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { DisposablInlineLoader, DisposablMark, DsGlass } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWorkspace } from './WorkspaceContext'

const NAV_TABS: ReadonlyArray<{ id: TabId; label: string; icon: GlyphName }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'apps', label: 'Apps', icon: 'apps' },
  { id: 'guides', label: 'Guides', icon: 'guides' },
]

export function DesktopRail({
  duoActive,
  canToggleDuo,
  onToggleDuo,
  unreadGuidesCount,
}: {
  duoActive: boolean
  canToggleDuo: boolean
  onToggleDuo: () => void
  unreadGuidesCount: number
}) {
  const { activeTab, setActiveTab, apps, chatActive, onOpenSettings } = useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const [expanded, setExpanded] = useState(false)

  return (
    <aside
      className="ds-desktop-rail"
      data-expanded={expanded ? 'true' : undefined}
      aria-label="Workspace navigation"
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: expanded ? 'space-between' : 'center',
          width: '100%',
          marginBottom: 10,
          gap: 8,
        }}
      >
        <button
          type="button"
          className="ds-btn"
          aria-label="Disposabl Home"
          onClick={() => setActiveTab('home')}
          style={{
            minHeight: 40,
            paddingInline: expanded ? 6 : 0,
            gap: 10,
            borderRadius: 12,
          }}
        >
          <DisposablMark size={26} />
          {expanded ? (
            <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: '-0.025em' }}>
              Disposabl
            </span>
          ) : null}
        </button>
        {expanded ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Collapse sidebar"
            onClick={() => setExpanded(false)}
          >
            <Glyph name="sidebar" size={16} />
          </button>
        ) : null}
      </div>

      <nav
        aria-label="Primary tabs"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: '100%',
        }}
      >
        {NAV_TABS.map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              className="ds-btn ds-rail-tab"
              data-active={active ? 'true' : undefined}
              aria-label={tab.label}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                One.Haptics.selection()
                setActiveTab(tab.id)
              }}
            >
              <span className="ds-badge-host">
                <Glyph name={tab.icon} size={20} filled={active} />
                {tab.id === 'chat' && chatActive ? (
                  <span
                    className="ds-super-badge ds-pulse"
                    style={{
                      minWidth: 9,
                      minHeight: 9,
                      padding: 0,
                      backgroundColor: 'var(--ds-coral-mark)',
                      top: -2,
                      right: -3,
                    }}
                  />
                ) : null}
                {tab.id === 'apps' && apps.length > 0 && !expanded ? (
                  <span
                    className="ds-super-badge"
                    style={{
                      backgroundColor: 'var(--ds-surface-3)',
                      color: 'var(--ds-ink)',
                    }}
                  >
                    {apps.length > 99 ? '99+' : apps.length}
                  </span>
                ) : null}
                {tab.id === 'guides' && unreadGuidesCount > 0 && !expanded ? (
                  <span
                    className="ds-super-badge"
                    style={{
                      minWidth: 8,
                      minHeight: 8,
                      padding: 0,
                      backgroundColor: 'var(--ds-coral-mark)',
                      top: -1,
                      right: -2,
                    }}
                  />
                ) : null}
              </span>
              {expanded ? (
                <span style={{ flex: 1, textAlign: 'left', lineHeight: 1.2 }}>{tab.label}</span>
              ) : null}
              {expanded && tab.id === 'apps' && apps.length > 0 ? (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: 'var(--ds-ink-muted)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {apps.length}
                </span>
              ) : null}
            </button>
          )
        })}
      </nav>

      <div style={{ flex: 1 }} />

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: '100%',
          paddingTop: 10,
          borderTop: '1px solid var(--ds-border)',
        }}
      >
        {canToggleDuo ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            data-active={duoActive ? 'true' : undefined}
            aria-label={duoActive ? 'Close split workspace' : 'Open split workspace'}
            onClick={onToggleDuo}
          >
            <Glyph name="split" size={19} filled={duoActive} />
            {expanded ? <span>Split view</span> : null}
          </button>
        ) : null}

        {canToggleScheme ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => {
              One.Haptics.selection()
              setScheme(scheme === 'dark' ? 'light' : 'dark')
            }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={19} />
            {expanded ? <span>{scheme === 'dark' ? 'Light mode' : 'Dark mode'}</span> : null}
          </button>
        ) : null}

        {!expanded ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label="Expand sidebar"
            onClick={() => setExpanded(true)}
          >
            <Glyph name="sidebar" size={18} />
          </button>
        ) : null}

        {onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label="Settings"
            onClick={onOpenSettings}
          >
            <Glyph name="settings" size={19} />
            {expanded ? <span>Settings</span> : null}
          </button>
        ) : null}
      </div>
    </aside>
  )
}

/**
 * Native Floating Tab Bar — optimized for iOS 26 Liquid Glass, Android Material 3,
 * Web mobile, AND hinge-aware iPhone Duo (Book & Tabletop postures!).
 * In physical Book posture, anchors strictly inside the left segment so the tab bar
 * NEVER straddles the foldable hinge seam!
 */
export function MobileBottomDock({
  hidden = false,
  unreadGuidesCount,
  duoBookBounds,
}: {
  hidden?: boolean
  unreadGuidesCount: number
  duoBookBounds?: { left: number; width: number } | null
}) {
  const { activeTab, setActiveTab, apps, chatActive } = useWorkspace()
  if (hidden) return null

  const wrapStyle = duoBookBounds
    ? {
        left: duoBookBounds.left,
        right: 'auto' as const,
        width: duoBookBounds.width,
        display: 'flex' as const,
      }
    : undefined

  return (
    <nav
      className={duoBookBounds ? 'ds-mobile-dock-wrap ds-mobile-dock-duo' : 'ds-mobile-dock-wrap'}
      style={wrapStyle}
      aria-label="Primary navigation"
    >
      <DsGlass className="ds-mobile-dock" interactive>
        {NAV_TABS.map((tab) => {
          const active = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              className="ds-btn ds-dock-tab"
              data-active={active ? 'true' : undefined}
              aria-label={tab.label}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                One.Haptics.selection()
                setActiveTab(tab.id)
              }}
            >
              <span className="ds-badge-host">
                <Glyph name={tab.icon} size={21} filled={active} />
                {tab.id === 'chat' && chatActive && !active ? (
                  <span
                    className="ds-super-badge ds-pulse"
                    style={{
                      minWidth: 9,
                      minHeight: 9,
                      padding: 0,
                      backgroundColor: 'var(--ds-coral-mark)',
                      top: -2,
                      right: -4,
                    }}
                  />
                ) : null}
                {tab.id === 'apps' && apps.length > 0 && !active ? (
                  <span
                    className="ds-super-badge"
                    style={{
                      backgroundColor: 'var(--ds-surface-3)',
                      color: 'var(--ds-ink)',
                    }}
                  >
                    {apps.length > 99 ? '99+' : apps.length}
                  </span>
                ) : null}
                {tab.id === 'guides' && unreadGuidesCount > 0 && !active ? (
                  <span
                    className="ds-super-badge"
                    style={{
                      minWidth: 8,
                      minHeight: 8,
                      padding: 0,
                      backgroundColor: 'var(--ds-coral-mark)',
                      top: -2,
                      right: -3,
                    }}
                  />
                ) : null}
              </span>
            </button>
          )
        })}
      </DsGlass>
    </nav>
  )
}

export function TopChromeBar({
  title,
  duoActive,
  canToggleDuo,
  onToggleDuo,
  showBack,
  onBack,
  showRailControls = true,
}: {
  title: string
  duoActive: boolean
  canToggleDuo: boolean
  onToggleDuo: () => void
  showBack?: boolean
  onBack?: () => void
  showRailControls?: boolean
}) {
  const { activeTab, setActiveTab, chatActive, setPreviewSheetOpen, actions, onOpenSettings } =
    useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()

  return (
    <header className="ds-topbar">
      <div className="ds-topbar-left">
        {showBack && onBack ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Back"
            onClick={onBack}
          >
            <Glyph name="back" size={18} />
          </button>
        ) : (
          <DisposablMark size={25} />
        )}
        <h1 className="ds-topbar-title">{title}</h1>
      </div>

      <div className="ds-topbar-right">
        {chatActive && activeTab !== 'chat' ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            aria-label="Open active build in Chat"
            onClick={() => setActiveTab('chat')}
            style={{ minHeight: 36, padding: '0 12px', gap: 7, fontSize: 12.5 }}
          >
            <DisposablInlineLoader />
            <span>Building</span>
          </button>
        ) : null}

        {showRailControls ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={
              canToggleDuo
                ? duoActive
                  ? 'Close split workspace'
                  : 'Open split workspace'
                : 'Open live app preview'
            }
            onClick={() => {
              One.Haptics.selection()
              if (canToggleDuo) onToggleDuo()
              else setPreviewSheetOpen(true)
            }}
            style={
              duoActive
                ? { backgroundColor: 'var(--ds-inverse)', color: 'var(--ds-inverse-ink)' }
                : undefined
            }
          >
            <Glyph name="split" size={17} filled={duoActive} />
          </button>
        ) : null}

        {showRailControls && canToggleScheme && !onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => {
              One.Haptics.selection()
              setScheme(scheme === 'dark' ? 'light' : 'dark')
            }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={17} />
          </button>
        ) : null}

        {actions}

        {showRailControls && onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Settings"
            onClick={onOpenSettings}
          >
            <Glyph name="settings" size={18} />
          </button>
        ) : null}
      </div>
    </header>
  )
}
