import { platform, useCommand, useSafeAreaInsets } from 'one'
import { useEffect, useState } from 'react'
import { hapticImpact, hapticSelection, readStorage, writeStorage } from '../../lib/native'
import { appHealth, type TabId } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { useWorkspace } from './WorkspaceContext'

const SIDEBAR_PREF_KEY = 'disposabl.sidebar.expanded'
const NAV_TABS: ReadonlyArray<{ id: TabId; label: string; icon: GlyphName }> = [
  { id: 'chat', label: 'Chat', icon: 'chat' },
  { id: 'apps', label: 'Apps', icon: 'apps' },
  { id: 'guides', label: 'Guides', icon: 'guides' },
]

function getUserInitials(label?: string | null): string {
  const clean = (label ?? '').trim()
  if (!clean) return ''
  const base = clean.includes('@') ? clean.split('@')[0]! : clean
  const parts = base
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase()
  return base.slice(0, 2).toUpperCase()
}

function readSavedSidebarState(): boolean | null {
  try {
    const raw = readStorage(SIDEBAR_PREF_KEY)
    return raw === '1' ? true : raw === '0' ? false : null
  } catch {
    return null
  }
}

export function DesktopRail({
  duoActive,
  canToggleDuo,
  onToggleDuo,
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
    startNewApp,
    chatActive,
    credits,
    openPlans,
    isAuthenticated,
    userLabel,
    onOpenSettings,
  } = useWorkspace()
  const initials = getUserInitials(userLabel)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const wideDesktop = useWidthAtLeast(1040)
  const [userPref, setUserPref] = useState<boolean | null>(readSavedSidebarState)
  const expanded = userPref ?? (platform === 'macos' || wideDesktop)

  const toggleSidebar = () => {
    hapticSelection()
    const next = !expanded
    setUserPref(next)
    writeStorage(SIDEBAR_PREF_KEY, next ? '1' : '0')
  }
  useCommand('view.sidebar', toggleSidebar)

  useEffect(() => {
    if (platform !== 'web' || typeof window === 'undefined') return
    const onKeyDown = (event: Event) => {
      const e = event as KeyboardEvent
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setUserPref((prev) => {
          const next = !(prev ?? wideDesktop)
          writeStorage(SIDEBAR_PREF_KEY, next ? '1' : '0')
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
          aria-label="Disposabl Chat"
          onClick={() => setActiveTab('chat')}
          style={{
            minHeight: 34,
            minWidth: expanded ? undefined : 40,
            paddingInline: expanded ? 6 : 0,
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
            color: 'var(--ds-ink-muted)',
          }}
        >
          <Glyph name="sidebar" size={15} />
        </button>
      </div>

      <button
        type="button"
        className="ds-btn ds-rail-tab ds-rail-new"
        aria-label="Create new app"
        onClick={() => {
          hapticImpact('light')
          startNewApp()
        }}
        style={{ width: expanded ? '100%' : 36 }}
      >
        <Glyph name="plus" size={15} />
        {expanded ? <span>New App</span> : null}
      </button>

      <nav aria-label="Primary tabs" className="ds-col" style={{ gap: 3, width: '100%' }}>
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
                hapticSelection()
                if (tab.id === 'apps' && activeTab === 'apps') selectApp(null, true)
                else setActiveTab(tab.id)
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
                  className="ds-tabular"
                  style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--ds-ink-muted)' }}
                >
                  {apps.length}
                </span>
              ) : null}
            </button>
          )
        })}
      </nav>

      {expanded && sidebarApps.length > 0 ? (
        <div className="ds-rail-section">
          <span className="ds-eyebrow" style={{ fontSize: 11, padding: '0 8px 4px' }}>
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
                  hapticSelection()
                  selectApp(app.slug, true)
                }}
                style={{ minHeight: 36, padding: '0 8px', gap: 9 }}
              >
                <AppGlyphTile name={app.name} slug={app.slug} size={22} />
                <span
                  className="ds-truncate"
                  style={{ flex: 1, textAlign: 'left', fontSize: 13, fontWeight: 550 }}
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

      <div className="ds-rail-footer">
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
            <span className="ds-row" style={{ minWidth: 0 }}>
              <Glyph
                name="credit"
                size={15.5}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              <span
                className="ds-tabular"
                style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap' }}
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
              hapticSelection()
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
            aria-label={isAuthenticated ? 'Account and settings' : 'Settings'}
            onClick={onOpenSettings}
          >
            {isAuthenticated ? (
              <span className="ds-user-avatar is-sm" aria-hidden="true">
                {initials || <Glyph name="user" size={13} />}
              </span>
            ) : (
              <Glyph name="settings" size={18} />
            )}
            {expanded ? (
              <span className="ds-truncate" style={{ flex: 1, textAlign: 'left' }}>
                {isAuthenticated ? (userLabel ?? 'Account') : 'Settings'}
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    </aside>
  )
}

export function WebFlushTabBar(_props: { unreadGuidesCount: number }) {
  const { activeTab, setActiveTab, chatActive, selectApp } = useWorkspace()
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
              hapticSelection()
              if (tab.id === 'apps' && activeTab === 'apps') selectApp(null, true)
              else setActiveTab(tab.id)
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
  const buildBtn = showBuilding ? (
    <button
      type="button"
      className="ds-btn ds-secondary-pill ds-pill-sm"
      aria-label="Open active build in Chat"
      onClick={() => setActiveTab('chat')}
      style={{ gap: 6 }}
    >
      <DisposablInlineLoader />
      <span>Building</span>
    </button>
  ) : null

  if (showBack && onBack) {
    return (
      <header className="ds-topbar" style={{ paddingInline: 16, minHeight: 48 }}>
        <div className="ds-topbar-left">
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm ds-icon-32"
            aria-label="Back"
            onClick={onBack}
          >
            <Glyph name="back" size={16} />
          </button>
          <h1 className="ds-topbar-title">{title}</h1>
        </div>
        <div className="ds-topbar-right">
          {buildBtn}
          {actions}
        </div>
      </header>
    )
  }
  if (!showBuilding && !actions) return null
  return (
    <div className="ds-desktop-float-bar">
      {buildBtn}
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
    isAuthenticated,
    userLabel,
    onOpenSettings,
  } = useWorkspace()
  const initials = getUserInitials(userLabel)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const isRegularWidth = useWidthAtLeast(768)
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const isIpadTopTabs = platform === 'ios' && !duoActive && isRegularWidth
  const duoRightClearance =
    platform === 'ios' && !duoActive && insets.right >= 12 ? Math.max(58, insets.right + 44) : 16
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
              className="ds-btn ds-icon-circle-sm ds-icon-34"
              aria-label="Back"
              onClick={onBack}
            >
              <Glyph name="back" size={16} />
            </button>
            <h1 className="ds-topbar-title" style={isIpadTopTabs ? { maxWidth: 180 } : undefined}>
              {title}
            </h1>
          </>
        ) : (
          <h1 className={isIpadTopTabs ? 'ds-sr-only' : 'ds-topbar-title'}>{title}</h1>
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
            className={`ds-btn ds-icon-circle-sm ds-icon-34${duoActive ? ' ds-modal-inv-icon' : ''}`}
            aria-label={
              canToggleDuo
                ? duoActive
                  ? 'Close split workspace'
                  : 'Open split workspace'
                : 'Open live app preview'
            }
            onClick={() => {
              hapticSelection()
              if (canToggleDuo) onToggleDuo()
              else setPreviewSheetOpen(true)
            }}
          >
            <Glyph name="split" size={16} filled={duoActive} />
          </button>
        ) : null}

        {showRailControls && canToggleScheme && !onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm ds-icon-34"
            aria-label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => {
              hapticSelection()
              setScheme(scheme === 'dark' ? 'light' : 'dark')
            }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
        ) : null}

        {actions}

        {showRailControls && onOpenSettings ? (
          <button
            type="button"
            className={
              isAuthenticated ? 'ds-btn ds-user-avatar' : 'ds-btn ds-icon-circle-sm ds-icon-34'
            }
            aria-label={isAuthenticated ? 'Account and settings' : 'Settings'}
            onClick={onOpenSettings}
            style={
              isAuthenticated
                ? undefined
                : {
                    backgroundColor: 'var(--ds-surface)',
                    border: '1px solid var(--ds-border)',
                    borderRadius: 999,
                  }
            }
          >
            {isAuthenticated ? (
              initials ? (
                <span>{initials}</span>
              ) : (
                <Glyph name="user" size={15} />
              )
            ) : (
              <Glyph name="settings" size={16} />
            )}
          </button>
        ) : null}
      </div>
    </header>
  )
}
