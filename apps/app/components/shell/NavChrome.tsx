import { One, useCommand, useSafeAreaInsets } from 'one'
import { useEffect, useState } from 'react'
import { appHealth, type TabId } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { useWorkspace } from './WorkspaceContext'

const SIDEBAR_PREF_KEY = 'disposabl.sidebar.expanded'

const NAV_TABS: ReadonlyArray<{ id: TabId; label: string; icon: GlyphName }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'apps', label: 'Apps', icon: 'apps' },
  { id: 'guides', label: 'Guides', icon: 'guides' },
]

function readSavedSidebarState(): boolean | null {
  try {
    const raw = One.Storage.getItem(SIDEBAR_PREF_KEY)
    if (raw === '1') return true
    if (raw === '0') return false
  } catch {}
  return null
}

/**
 * macOS & Web Sidebar with proper persisted Expand / Collapse.
 * Top toggle button is always accessible in both expanded and collapsed states.
 */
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
  const {
    activeTab,
    setActiveTab,
    apps,
    selectedAppSlug,
    selectApp,
    setNewAppOpen,
    chatActive,
    credits,
    openPlans,
    onOpenSettings,
  } = useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const wideDesktop = useWidthAtLeast(1040)
  const [userPref, setUserPref] = useState<boolean | null>(() => readSavedSidebarState())
  const expanded = userPref ?? (One.platform === 'macos' || wideDesktop)

  const toggleSidebar = () => {
    One.Haptics.selection()
    const next = !expanded
    setUserPref(next)
    try {
      One.Storage.setItem(SIDEBAR_PREF_KEY, next ? '1' : '0')
    } catch {}
  }

  useCommand('view.sidebar', toggleSidebar)

  useEffect(() => {
    if (One.platform !== 'web' || typeof window === 'undefined') return
    const onKeyDown = (event: Event) => {
      const e = event as KeyboardEvent
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setUserPref((prev) => {
          const current = prev ?? wideDesktop
          const next = !current
          try {
            One.Storage.setItem(SIDEBAR_PREF_KEY, next ? '1' : '0')
          } catch {}
          return next
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [wideDesktop])

  const sidebarApps = apps.slice(0, 5)
  const isLowCredits = credits !== null && credits <= 50

  return (
    <aside
      className="ds-desktop-rail"
      data-expanded={expanded ? 'true' : undefined}
      aria-label="Workspace navigation"
    >
      {/* Top Brand + Expand/Collapse Control */}
      <div
        style={{
          display: 'flex',
          flexDirection: expanded ? 'row' : 'column',
          alignItems: 'center',
          justifyContent: expanded ? 'space-between' : 'center',
          width: '100%',
          marginBottom: 6,
          gap: 6,
        }}
      >
        <button
          type="button"
          className="ds-btn"
          aria-label="Disposabl Home"
          onClick={() => setActiveTab('home')}
          style={{
            minHeight: 34,
            minWidth: expanded ? undefined : 40,
            paddingLeft: expanded ? 6 : 0,
            paddingRight: expanded ? 6 : 0,
            gap: 8,
            borderRadius: 10,
          }}
        >
          <DisposablMark size={24} />
          {expanded ? (
            <span style={{ fontSize: 15, fontWeight: 750, letterSpacing: '-0.025em' }}>
              Disposabl
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className="ds-btn"
          aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-expanded={expanded}
          onClick={toggleSidebar}
          style={{
            width: expanded ? 28 : 34,
            height: 28,
            minWidth: expanded ? 28 : 34,
            minHeight: 28,
            borderRadius: 7,
            backgroundColor: 'transparent',
            color: 'var(--ds-ink-muted)',
          }}
        >
          <Glyph name="sidebar" size={15} />
        </button>
      </div>

      {/* Subtle New App Row (Machined Restraint — Zero Heavy Dark Banner) */}
      <button
        type="button"
        className="ds-btn ds-rail-tab"
        aria-label="Create new app"
        onClick={() => {
          One.Haptics.impact('light')
          setNewAppOpen(true)
        }}
        style={{
          width: expanded ? '100%' : 36,
          minHeight: 34,
          border: '1px solid var(--ds-border-strong)',
          backgroundColor: 'var(--ds-surface)',
          color: 'var(--ds-ink)',
          fontSize: 13,
          fontWeight: 580,
          marginBottom: 6,
        }}
      >
        <Glyph name="plus" size={15} />
        {expanded ? <span>New App</span> : null}
      </button>

      <nav
        aria-label="Primary tabs"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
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
                if (tab.id === 'apps' && activeTab === 'apps') {
                  selectApp(null, true)
                } else {
                  setActiveTab(tab.id)
                }
              }}
            >
              <span className="ds-badge-host">
                <Glyph name={tab.icon} size={18} filled={active} />
                {tab.id === 'chat' && chatActive ? (
                  <span className="ds-dot-badge ds-pulse" />
                ) : null}
              </span>
              {expanded ? (
                <span style={{ flex: 1, textAlign: 'left', lineHeight: 1.2 }}>{tab.label}</span>
              ) : null}
              {expanded && tab.id === 'apps' && apps.length > 0 ? (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 650,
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

      {/* Quick Apps Switcher when Expanded */}
      {expanded && sidebarApps.length > 0 ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            marginTop: 12,
            paddingTop: 12,
            borderTop: '1px solid var(--ds-border)',
            overflowY: 'auto',
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: 'var(--ds-ink-muted)',
              padding: '0 8px 4px',
            }}
          >
            Recent
          </span>
          {sidebarApps.map((app) => {
            const selected = activeTab === 'apps' && selectedAppSlug === app.slug
            const health = appHealth(app.deployments)
            return (
              <button
                key={app._id}
                type="button"
                className="ds-btn ds-rail-tab"
                data-active={selected ? 'true' : undefined}
                onClick={() => {
                  One.Haptics.selection()
                  selectApp(app.slug, true)
                }}
                style={{ minHeight: 36, padding: '0 8px', gap: 9 }}
              >
                <AppGlyphTile name={app.name} slug={app.slug} size={22} />
                <span
                  style={{
                    flex: 1,
                    textAlign: 'left',
                    fontSize: 13,
                    fontWeight: 550,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {app.name}
                </span>
                {health === 'building' ? <DisposablInlineLoader /> : null}
                {health === 'error' ? (
                  <Glyph name="alert" size={13} color="var(--ds-error)" />
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      <div style={{ flex: 1 }} />

      {/* Quiet Monochrome Credits + Studio Utility Footer */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          width: '100%',
          paddingTop: 8,
          borderTop: '1px solid var(--ds-border)',
        }}
      >
        {expanded ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label="Manage plans and credits"
            onClick={openPlans}
            style={{
              width: '100%',
              minHeight: 34,
              padding: '0 8px',
              justifyContent: 'space-between',
              backgroundColor: isLowCredits ? 'var(--ds-coral-soft)' : 'transparent',
              color: isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink)',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                minWidth: 0,
              }}
            >
              <Glyph
                name="credit"
                size={15.5}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              <span
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                }}
              >
                {credits !== null ? `${credits.toLocaleString()} cr` : '$5/mo'}
              </span>
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 550,
                color: isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-muted)',
                flexShrink: 0,
              }}
            >
              {isLowCredits ? 'Top up' : 'Plans'}
            </span>
          </button>
        ) : (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label="Plans and credits"
            onClick={openPlans}
          >
            <span className="ds-badge-host">
              <Glyph
                name="credit"
                size={17}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              {isLowCredits ? <span className="ds-dot-badge" /> : null}
            </span>
          </button>
        )}

        {canToggleDuo ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            data-active={duoActive ? 'true' : undefined}
            aria-label={duoActive ? 'Hide split preview' : 'Show split preview'}
            onClick={onToggleDuo}
          >
            <Glyph name="split" size={18} filled={duoActive} />
            {expanded ? <span>Split</span> : null}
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
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={18} />
            {expanded ? <span>{scheme === 'dark' ? 'Light' : 'Dark'}</span> : null}
          </button>
        ) : null}

        {onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-rail-tab"
            aria-label="Settings"
            onClick={onOpenSettings}
          >
            <Glyph name="settings" size={18} />
            {expanded ? <span>Settings</span> : null}
          </button>
        ) : null}
      </div>
    </aside>
  )
}

/**
 * Standard flush bottom tab bar for narrow mobile Web viewports (< 768px).
 * Native iOS uses real SwiftUI iOS.TabView; native Android uses Jetpack Compose NavigationBar.
 */
export function WebFlushTabBar({ unreadGuidesCount }: { unreadGuidesCount: number }) {
  const { activeTab, setActiveTab, apps, chatActive, selectApp } = useWorkspace()

  return (
    <nav className="ds-web-tabbar" aria-label="Primary navigation">
      {NAV_TABS.map((tab) => {
        const active = activeTab === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            className="ds-btn ds-web-tab"
            data-active={active ? 'true' : undefined}
            aria-label={tab.label}
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              One.Haptics.selection()
              if (tab.id === 'apps' && activeTab === 'apps') {
                selectApp(null, true)
              } else {
                setActiveTab(tab.id)
              }
            }}
          >
            <span className="ds-badge-host">
              <Glyph name={tab.icon} size={19} filled={active} />
              {tab.id === 'chat' && chatActive && !active ? (
                <span className="ds-dot-badge ds-pulse" />
              ) : null}
            </span>
            <span className="ds-web-tab-label">{tab.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

/**
 * Minimal top bar for Desktop / macOS when the sidebar already carries branding & navigation.
 * Shows Back + app name on App Detail, or a borderless inline right-aligned strip only when needed.
 */
export function DesktopTopBar({
  title,
  showBack,
  onBack,
}: {
  title: string
  showBack?: boolean
  onBack?: () => void
}) {
  const { activeTab, setActiveTab, chatActive, actions } = useWorkspace()
  const showBuilding = chatActive && activeTab !== 'chat'

  if (showBack && onBack) {
    return (
      <header
        className="ds-topbar"
        style={{
          paddingLeft: 16,
          paddingRight: 16,
          minHeight: 48,
        }}
      >
        <div className="ds-topbar-left">
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Back"
            onClick={onBack}
            style={{ width: 32, height: 32, minWidth: 32, minHeight: 32 }}
          >
            <Glyph name="back" size={16} />
          </button>
          <h1 className="ds-topbar-title">{title}</h1>
        </div>
        <div className="ds-topbar-right">
          {showBuilding ? (
            <button
              type="button"
              className="ds-btn ds-secondary-pill"
              aria-label="Open active build in Chat"
              onClick={() => setActiveTab('chat')}
              style={{ minHeight: 32, padding: '0 10px', gap: 6, fontSize: 12 }}
            >
              <DisposablInlineLoader />
              <span>Building</span>
            </button>
          ) : null}
          {actions}
        </div>
      </header>
    )
  }

  if (!showBuilding && !actions) return null

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 8,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 10,
        flexShrink: 0,
      }}
    >
      {showBuilding ? (
        <button
          type="button"
          className="ds-btn ds-secondary-pill"
          aria-label="Open active build in Chat"
          onClick={() => setActiveTab('chat')}
          style={{ minHeight: 32, padding: '0 10px', gap: 6, fontSize: 12 }}
        >
          <DisposablInlineLoader />
          <span>Building</span>
        </button>
      ) : null}
      {actions}
    </div>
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
  noSafeTop = false,
  topPad,
}: {
  title: string
  duoActive: boolean
  canToggleDuo: boolean
  onToggleDuo: () => void
  showBack?: boolean
  onBack?: () => void
  showRailControls?: boolean
  noSafeTop?: boolean
  topPad?: number
}) {
  const {
    activeTab,
    setActiveTab,
    chatActive,
    credits,
    openPlans,
    setPreviewSheetOpen,
    actions,
    onOpenSettings,
  } = useWorkspace()
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const isRegularWidth = useWidthAtLeast(768)
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }

  // iPadOS renders Apple's native floating tab pill centered at the top.
  // Keep our top chrome borderless and flank left/right cleanly so the pill is unobstructed.
  const isIpadTopTabs = One.platform === 'ios' && !duoActive && isRegularWidth

  // iPhone Duo cover screen has a top-right camera cutout & right-edge vertical tab rail.
  const duoRightClearance =
    One.platform === 'ios' && !duoActive && insets.right >= 12
      ? Math.max(58, insets.right + 44)
      : 16

  // Only show split/preview toggle in top bar when desktop/wide split is toggleable OR on mobile Chat
  // (avoid showing a desktop split icon on narrow iPhone Apps root, and avoid duplicating Chat's preview trigger).
  const showPreviewToggle = canToggleDuo || (!duoActive && showRailControls && activeTab === 'chat')
  const isLowCredits = credits !== null && credits <= 50

  return (
    <header
      className="ds-topbar"
      style={{
        paddingLeft: isIpadTopTabs ? 18 : 16,
        paddingRight: isIpadTopTabs ? 18 : duoRightClearance,
        ...(isIpadTopTabs
          ? {
              minHeight: 58,
              borderBottomWidth: 0,
              borderBottomColor: 'transparent',
              backgroundColor: 'transparent',
            }
          : null),
        ...(typeof topPad === 'number'
          ? { paddingTop: topPad }
          : noSafeTop
            ? { paddingTop: 8 }
            : null),
      }}
    >
      <div className="ds-topbar-left">
        {showBack && onBack ? (
          <>
            <button
              type="button"
              className="ds-btn ds-icon-circle-sm"
              aria-label="Back"
              onClick={onBack}
              style={{ width: 34, height: 34, minWidth: 34, minHeight: 34 }}
            >
              <Glyph name="back" size={16} />
            </button>
            <h1 className="ds-topbar-title" style={isIpadTopTabs ? { maxWidth: 180 } : undefined}>
              {title}
            </h1>
          </>
        ) : (
          <>
            {showRailControls ? <DisposablMark size={24} /> : null}
            {isIpadTopTabs ? (
              <h1 className="ds-sr-only">{title}</h1>
            ) : (
              <h1 className="ds-topbar-title">{title}</h1>
            )}
          </>
        )}
      </div>

      <div className="ds-topbar-right">
        {chatActive && activeTab !== 'chat' ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            aria-label="Open active build in Chat"
            onClick={() => setActiveTab('chat')}
            style={{ minHeight: 34, padding: '0 10px', gap: 6, fontSize: 12 }}
          >
            <DisposablInlineLoader />
            {!isIpadTopTabs ? <span>Building</span> : null}
          </button>
        ) : null}

        {/* Clean Credits / Plans Pill */}
        {showRailControls ? (
          <button
            type="button"
            className="ds-btn ds-credits-pill"
            data-low={isLowCredits ? 'true' : undefined}
            aria-label="Plans and credits"
            onClick={openPlans}
            style={{
              backgroundColor: isLowCredits ? 'var(--ds-coral-soft)' : 'var(--ds-surface)',
              border: isLowCredits ? '1px solid var(--ds-coral)' : '1px solid var(--ds-border)',
              borderRadius: 999,
              paddingLeft: 10,
              paddingRight: 11,
              whiteSpace: 'nowrap',
            }}
          >
            <Glyph
              name="credit"
              size={14}
              color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
            />
            <span>{credits !== null ? credits.toLocaleString() : 'Plans'}</span>
          </button>
        ) : null}

        {showPreviewToggle ? (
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
                ? {
                    width: 34,
                    height: 34,
                    minWidth: 34,
                    minHeight: 34,
                    backgroundColor: 'var(--ds-inverse)',
                    color: 'var(--ds-inverse-ink)',
                  }
                : { width: 34, height: 34, minWidth: 34, minHeight: 34 }
            }
          >
            <Glyph name="split" size={16} filled={duoActive} />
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
            style={{ width: 34, height: 34, minWidth: 34, minHeight: 34 }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
        ) : null}

        {actions}

        {showRailControls && onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Settings"
            onClick={onOpenSettings}
            style={{
              width: 34,
              height: 34,
              minWidth: 34,
              minHeight: 34,
              backgroundColor: 'var(--ds-surface)',
              border: '1px solid var(--ds-border)',
              borderRadius: 999,
            }}
          >
            <Glyph name="settings" size={16} />
          </button>
        ) : null}
      </div>
    </header>
  )
}
