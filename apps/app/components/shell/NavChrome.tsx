import { platform, useCommand, useCommandShortcut, usePathname, useSafeAreaInsets } from 'one'
import { Tooltip } from 'one/ui'
import { useState, type ReactNode } from 'react'
import { hapticImpact, hapticSelection, readStorage, writeStorage } from '../../lib/native'
import { appHealth, type TabId } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { useWorkspace } from './WorkspaceContext'

const SIDEBAR_PREF_KEY = 'disposabl.sidebar.expanded'
const NAV_TABS: ReadonlyArray<{ id: TabId; label: string; icon: GlyphName; commandId: string }> = [
  { id: 'chat', label: 'Chat', icon: 'chat', commandId: 'nav.chat' },
  { id: 'apps', label: 'Apps', icon: 'apps', commandId: 'nav.apps' },
  { id: 'guides', label: 'Guides', icon: 'guides', commandId: 'nav.guides' },
]

function RailActionButton({
  expanded,
  tooltip,
  shortcut,
  className,
  onClick,
  ariaLabel,
  ariaCurrent,
  dataActive,
  width,
  color,
  children,
}: {
  expanded: boolean
  tooltip: string
  shortcut?: string
  className: string
  onClick: () => void
  ariaLabel: string
  ariaCurrent?: 'page'
  dataActive?: 'true'
  width?: number | string
  color?: string
  children: ReactNode
}) {
  const inlineStyle = width !== undefined || color !== undefined ? { width, color } : undefined

  if (expanded) {
    return (
      <button
        type="button"
        className={className}
        data-active={dataActive}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        onClick={onClick}
        style={inlineStyle}
      >
        {children}
      </button>
    )
  }

  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        className={className}
        data-active={dataActive}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        onClick={onClick}
        style={inlineStyle}
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Popup side="inline-end" sideOffset={8} className="ds-tooltip-popup">
        <span>{tooltip}</span>
        {shortcut ? <kbd className="ds-kbd">{shortcut}</kbd> : null}
      </Tooltip.Popup>
    </Tooltip.Root>
  )
}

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
    settingsPageOpen,
    setSettingsPageOpen,
  } = useWorkspace()
  const pathname = usePathname()
  const isSettingsActive = settingsPageOpen || pathname === '/settings'
  const initials = getUserInitials(userLabel)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const wideDesktop = useWidthAtLeast(1040)
  const [userPref, setUserPref] = useState<boolean | null>(readSavedSidebarState)
  const expanded = userPref ?? (platform === 'macos' || wideDesktop)

  const newShortcut = useCommandShortcut('app.new')
  const chatShortcut = useCommandShortcut('nav.chat')
  const appsShortcut = useCommandShortcut('nav.apps')
  const guidesShortcut = useCommandShortcut('nav.guides')
  const splitShortcut = useCommandShortcut('view.split')
  const settingsShortcut = useCommandShortcut('nav.settings')
  const tabShortcuts: Record<TabId, string | undefined> = {
    chat: chatShortcut,
    apps: appsShortcut,
    guides: guidesShortcut,
  }

  const toggleSidebar = () => {
    hapticSelection()
    const next = !expanded
    setUserPref(next)
    writeStorage(SIDEBAR_PREF_KEY, next ? '1' : '0')
  }
  useCommand('view.sidebar', toggleSidebar)

  const sidebarApps = apps.slice(0, 5)
  const isLowCredits = credits !== null && credits <= 50

  return (
    <Tooltip.Provider delay={400}>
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
            marginBottom: 8,
            gap: 8,
            paddingInline: expanded ? 4 : 0,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              minHeight: 36,
              color: 'var(--ds-ink)',
            }}
          >
            <DisposablMark size={24} />
            {expanded ? (
              <span style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-0.02em' }}>
                Disposabl
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="ds-btn"
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={expanded}
            onClick={toggleSidebar}
            style={{
              width: 32,
              height: 32,
              minWidth: 32,
              minHeight: 32,
              borderRadius: 8,
              color: 'var(--ds-ink-muted)',
            }}
          >
            <Glyph name="sidebar" size={16} />
          </button>
        </div>

        <RailActionButton
          expanded={expanded}
          tooltip="New app"
          shortcut={newShortcut}
          className="ds-btn ds-rail-tab ds-rail-new"
          ariaLabel="Create new app"
          onClick={() => {
            hapticImpact('light')
            startNewApp()
          }}
          width={expanded ? '100%' : 36}
        >
          <Glyph name="plus" size={15} />
          {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>New app</span> : null}
          {expanded && newShortcut ? <kbd className="ds-kbd">{newShortcut}</kbd> : null}
        </RailActionButton>

        <nav aria-label="Primary tabs" className="ds-col" style={{ gap: 2, width: '100%' }}>
          {NAV_TABS.map((tab) => {
            const active = !isSettingsActive && activeTab === tab.id
            const shortcut = tabShortcuts[tab.id]
            return (
              <RailActionButton
                key={tab.id}
                expanded={expanded}
                tooltip={tab.label}
                shortcut={shortcut}
                className="ds-btn ds-rail-tab"
                dataActive={active ? 'true' : undefined}
                ariaLabel={tab.label}
                ariaCurrent={active ? 'page' : undefined}
                onClick={() => {
                  hapticSelection()
                  if (tab.id === 'apps' && activeTab === 'apps') selectApp(null, true)
                  else setActiveTab(tab.id)
                }}
              >
                <span className="ds-badge-host">
                  <Glyph name={tab.icon} size={18} filled={active} />
                  {tab.id === 'chat' && chatActive ? <span className="ds-dot-badge" /> : null}
                </span>
                {expanded ? (
                  <span style={{ flex: 1, textAlign: 'left', lineHeight: 1.2 }}>{tab.label}</span>
                ) : null}
                {expanded && tab.id === 'apps' && apps.length > 0 ? (
                  <span
                    className="ds-tabular"
                    style={{ fontSize: 12, fontWeight: 500, color: 'var(--ds-ink-muted)' }}
                  >
                    {apps.length}
                  </span>
                ) : expanded && shortcut ? (
                  <kbd className="ds-kbd">{shortcut}</kbd>
                ) : null}
              </RailActionButton>
            )
          })}
        </nav>

        {expanded && sidebarApps.length > 0 ? (
          <div className="ds-rail-section">
            <span className="ds-eyebrow" style={{ padding: '0 8px 8px' }}>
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
                  style={{ minHeight: 34, padding: '0 8px', gap: 8 }}
                >
                  <AppGlyphTile name={app.name} slug={app.slug} iconUrl={app.iconUrl} size={20} />
                  <span
                    className="ds-truncate"
                    style={{ flex: 1, textAlign: 'left', fontSize: 13.5, fontWeight: 500 }}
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
          {canToggleDuo ? (
            <RailActionButton
              expanded={expanded}
              tooltip={duoActive ? 'Hide split preview' : 'Split preview'}
              shortcut={splitShortcut}
              className="ds-btn ds-rail-tab"
              dataActive={duoActive ? 'true' : undefined}
              ariaLabel={duoActive ? 'Hide split preview' : 'Show split preview'}
              onClick={onToggleDuo}
            >
              <Glyph name="split" size={18} filled={duoActive} />
              {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>Split preview</span> : null}
              {expanded && splitShortcut ? <kbd className="ds-kbd">{splitShortcut}</kbd> : null}
            </RailActionButton>
          ) : null}

          <RailActionButton
            expanded={expanded}
            tooltip={credits !== null ? `${credits.toLocaleString()} credits` : 'Plans & credits'}
            className="ds-btn ds-rail-tab"
            ariaLabel="Plans and credits"
            onClick={openPlans}
            color={isLowCredits ? 'var(--ds-coral)' : undefined}
          >
            <span className="ds-badge-host">
              <Glyph
                name="credit"
                size={17}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              {isLowCredits ? <span className="ds-dot-badge" /> : null}
            </span>
            {expanded ? (
              <span className="ds-tabular" style={{ flex: 1, textAlign: 'left', fontSize: 13.5 }}>
                {credits !== null ? `${credits.toLocaleString()} credits` : 'Plans & credits'}
              </span>
            ) : null}
          </RailActionButton>

          <RailActionButton
            expanded={expanded}
            tooltip="Settings & connections"
            className="ds-btn ds-rail-tab"
            dataActive={isSettingsActive ? 'true' : undefined}
            ariaLabel="Settings and connections"
            ariaCurrent={isSettingsActive ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              setSettingsPageOpen(true)
            }}
          >
            <Glyph name="settings" size={17} filled={isSettingsActive} />
            {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>Settings</span> : null}
          </RailActionButton>

          {!onOpenSettings && canToggleScheme ? (
            <RailActionButton
              expanded={expanded}
              tooltip={scheme === 'dark' ? 'Light mode' : 'Dark mode'}
              className="ds-btn ds-rail-tab"
              ariaLabel={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => {
                hapticSelection()
                setScheme(scheme === 'dark' ? 'light' : 'dark')
              }}
            >
              <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={18} />
              {expanded ? <span>{scheme === 'dark' ? 'Light mode' : 'Dark mode'}</span> : null}
            </RailActionButton>
          ) : null}

          {onOpenSettings ? (
            <RailActionButton
              expanded={expanded}
              tooltip={isAuthenticated ? 'Account' : 'Settings'}
              shortcut={settingsShortcut}
              className="ds-btn ds-rail-tab"
              ariaLabel={isAuthenticated ? 'Account and settings' : 'Settings'}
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
                  {isAuthenticated ? 'Account' : 'Settings'}
                </span>
              ) : null}
              {expanded && settingsShortcut ? (
                <kbd className="ds-kbd">{settingsShortcut}</kbd>
              ) : null}
            </RailActionButton>
          ) : null}
        </div>
      </aside>
    </Tooltip.Provider>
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
                <span className="ds-dot-badge" />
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
  splitPaneHeader = false,
}: {
  title: string
  showBack?: boolean
  onBack?: () => void
  splitPaneHeader?: boolean
}) {
  const { actions } = useWorkspace()

  if (showBack && onBack) {
    return (
      <header className="ds-topbar" style={{ paddingInline: 16, minHeight: 48 }}>
        <div className="ds-topbar-left">
          <button
            type="button"
            className="ds-btn"
            aria-label={`Back to ${title}`}
            onClick={onBack}
            style={{
              minHeight: platform === 'ios' || platform === 'android' ? 44 : 32,
              padding: '0 8px 0 4px',
              borderRadius: 8,
              gap: 6,
              color: 'var(--ds-ink)',
            }}
          >
            <Glyph name="back" size={16} />
            <span className="ds-topbar-title">{title}</span>
          </button>
        </div>
        <div className="ds-topbar-right">{actions}</div>
      </header>
    )
  }

  if (splitPaneHeader) {
    return (
      <header
        className="ds-topbar"
        style={{
          paddingInline: 16,
          minHeight: 48,
          height: 48,
          borderBottom: '1px solid var(--ds-border)',
        }}
      >
        <div className="ds-topbar-left">
          <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ds-ink)' }}>{title}</span>
        </div>
        <div className="ds-topbar-right">{actions}</div>
      </header>
    )
  }

  if (!actions) return null
  return <div className="ds-desktop-float-bar">{actions}</div>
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
    apps,
    credits,
    openPlans,
    setPreviewSheetOpen,
    actions,
    isAuthenticated,
    userLabel,
    onOpenSettings,
    settingsPageOpen,
    setSettingsPageOpen,
  } = useWorkspace()
  const pathname = usePathname()
  const isSettingsActive = settingsPageOpen || pathname === '/settings'
  const initials = getUserInitials(userLabel)
  const isRegularWidth = useWidthAtLeast(768)
  const insets =
    typeof useSafeAreaInsets === 'function'
      ? useSafeAreaInsets()
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const isIpadTopTabs = platform === 'ios' && !duoActive && isRegularWidth
  const duoRightClearance =
    platform === 'ios' && !duoActive && insets.right >= 12 ? Math.max(58, insets.right + 44) : 16
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const showPreviewToggle =
    apps.length > 0 && (canToggleDuo || (!duoActive && showRailControls && activeTab === 'chat'))
  const isLowCredits = credits !== null && credits <= 50

  return (
    <header
      className={`ds-topbar${platform === 'android' ? ' is-android' : ''}`}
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
          <button
            type="button"
            className="ds-btn"
            aria-label={`Back to ${title}`}
            onClick={onBack}
            style={{
              minHeight: platform === 'ios' || platform === 'android' ? 44 : 36,
              padding: '0 10px 0 4px',
              borderRadius: 999,
              gap: 6,
              color: 'var(--ds-ink)',
            }}
          >
            <Glyph name="back" size={16} />
            <span className="ds-topbar-title" style={isIpadTopTabs ? { maxWidth: 180 } : undefined}>
              {title}
            </span>
          </button>
        ) : (
          <h1 className={isIpadTopTabs ? 'ds-sr-only' : 'ds-topbar-title'}>{title}</h1>
        )}
      </div>

      <div className="ds-topbar-right">
        {showPreviewToggle ? (
          <button
            type="button"
            className={`ds-btn ds-icon-circle-sm${duoActive ? ' ds-modal-inv-icon' : ''}`}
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

        {showRailControls && !onOpenSettings && canToggleScheme ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => {
              hapticSelection()
              setScheme(scheme === 'dark' ? 'light' : 'dark')
            }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={16} />
          </button>
        ) : null}

        {showRailControls && !onOpenSettings ? (
          <button
            type="button"
            className="ds-btn ds-icon-circle-sm"
            aria-label="Plans and credits"
            onClick={openPlans}
            style={
              isLowCredits
                ? {
                    backgroundColor: 'var(--ds-coral-soft)',
                    borderColor: 'var(--ds-coral)',
                    color: 'var(--ds-coral)',
                  }
                : undefined
            }
          >
            <Glyph
              name="credit"
              size={16}
              color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
            />
          </button>
        ) : null}

        {actions}

        {showRailControls && onOpenSettings ? (
          <button
            type="button"
            className={isAuthenticated ? 'ds-btn ds-user-avatar' : 'ds-btn ds-icon-circle-sm'}
            aria-label={isAuthenticated ? 'Account and settings' : 'Settings'}
            onClick={onOpenSettings}
          >
            <span className="ds-badge-host">
              {isAuthenticated ? (
                initials ? (
                  <span>{initials}</span>
                ) : (
                  <Glyph name="user" size={16} />
                )
              ) : (
                <Glyph name="settings" size={16} />
              )}
              {isLowCredits ? <span className="ds-dot-badge" /> : null}
            </span>
          </button>
        ) : null}
      </div>
    </header>
  )
}
