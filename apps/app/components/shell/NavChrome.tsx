import { Segmented } from '../ui/segmented'
import { platform, useCommand, useCommandShortcut, usePathname, useSafeAreaInsets } from 'one'
import { Menu, Tooltip } from 'one/ui'
import { useState, type ReactNode } from 'react'
import { hapticImpact, hapticSelection, readStorage, writeStorage } from '../../lib/native'
import { appHealth, type AppItem, type TabId } from '../../lib/types'
import { RollingNumber } from '../ui/rolling-number'
import type { AppSection } from '../../lib/urlSync'
import { useAppScheme } from '../../lib/useScheme'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
  useWorkspaceUI,
} from './WorkspaceContext'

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
  const { activeTab, onOpenSettings, settingsPageOpen } = useWorkspaceUI()
  const { apps, activeApp, selectedAppSlug, appSection, chatActive } = useWorkspaceApps()
  const { credits, isAuthenticated, userLabel } = useWorkspaceBilling()
  const { setActiveTab, selectApp, openAppSection, startNewApp, openPlans, setSettingsPageOpen } =
    useWorkspaceActions()
  const pathname = usePathname()
  const isSettingsActive = settingsPageOpen || pathname === '/settings'
  const initials = getUserInitials(userLabel)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const wideDesktop = useWidthAtLeast(1040)
  const [userPref, setUserPref] = useState<boolean | null>(readSavedSidebarState)
  const expanded = userPref ?? (platform === 'macos' || wideDesktop)

  const newShortcut = useCommandShortcut('app.new')
  const chatShortcut = useCommandShortcut('nav.chat')
  const guidesShortcut = useCommandShortcut('nav.guides')
  const splitShortcut = useCommandShortcut('view.split')
  const settingsShortcut = useCommandShortcut('nav.settings')

  const toggleSidebar = () => {
    hapticSelection()
    const next = !expanded
    setUserPref(next)
    writeStorage(SIDEBAR_PREF_KEY, next ? '1' : '0')
  }
  useCommand('view.sidebar', toggleSidebar)

  const isLowCredits = credits !== null && credits <= 50
  const isChatActive = !isSettingsActive && activeTab === 'chat'
  const isGuidesActive = !isSettingsActive && activeTab === 'guides'
  const isAllAppsActive = !isSettingsActive && activeTab === 'apps' && !selectedAppSlug
  const isViewingApp = !isSettingsActive && activeTab === 'apps' && Boolean(selectedAppSlug)

  const activeIsOwner = (activeApp?.access ?? 'owner') === 'owner'
  const appSections: ReadonlyArray<{
    id: AppSection
    label: string
    icon: GlyphName
  }> = [
    { id: 'details', label: 'Details', icon: 'apps' },
    ...(activeIsOwner
      ? [{ id: 'settings' as const, label: 'Secrets & Settings', icon: 'lock' as const }]
      : []),
  ]

  return (
    <Tooltip.Provider delay={400}>
      <aside
        className="ds-desktop-rail"
        data-expanded={expanded ? 'true' : undefined}
        aria-label="Workspace navigation"
      >
        {/* Top Row: Disposabl Logo + Collapse Toggle */}
        <div
          style={{
            display: 'flex',
            flexDirection: expanded ? 'row' : 'column',
            alignItems: 'center',
            justifyContent: expanded ? 'space-between' : 'center',
            width: '100%',
            marginBottom: 6,
            gap: 8,
            paddingInline: expanded ? 4 : 0,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              minHeight: 34,
              color: 'var(--ds-ink)',
            }}
          >
            <DisposablMark size={22} />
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
              width: 30,
              height: 30,
              minWidth: 30,
              minHeight: 30,
              borderRadius: 8,
              color: 'var(--ds-ink-muted)',
            }}
          >
            <Glyph name="sidebar" size={15} />
          </button>
        </div>

        {/* App Selector Dropdown right below Disposabl logo */}
        <Menu.Root>
          <Menu.Trigger
            className={`ds-btn ds-app-switcher${expanded ? '' : ' is-collapsed'}`}
            aria-label={activeApp ? `Switch app (${activeApp.name})` : 'Select app'}
          >
            {activeApp ? (
              <AppGlyphTile
                name={activeApp.name}
                slug={activeApp.slug}
                iconUrl={activeApp.iconUrl}
                size={20}
              />
            ) : (
              <Glyph name="apps" size={16} color="var(--ds-ink-secondary)" />
            )}
            {expanded ? (
              <>
                <span className="ds-truncate" style={{ flex: 1, textAlign: 'left' }}>
                  {activeApp ? activeApp.name : 'All apps'}
                </span>
                <Glyph name="chevron-down" size={13} color="var(--ds-ink-muted)" />
              </>
            ) : null}
          </Menu.Trigger>
          <Menu.Popup side="bottom" align="start" sideOffset={6} className="ds-menu-popup">
            {apps.length > 0 ? (
              <>
                <Menu.Group>
                  <Menu.GroupLabel className="ds-menu-group-label">Apps</Menu.GroupLabel>
                  {apps.map((app) => {
                    const isCurrent = activeApp?._id === app._id
                    const health = appHealth(app.deployments)
                    return (
                      <Menu.Item
                        key={app._id}
                        className="ds-menu-item"
                        onClick={() => {
                          hapticSelection()
                          const targetSection: AppSection = isViewingApp ? appSection : 'details'
                          openAppSection(app, targetSection)
                        }}
                      >
                        <AppGlyphTile
                          name={app.name}
                          slug={app.slug}
                          iconUrl={app.iconUrl}
                          size={18}
                        />
                        <span className="ds-truncate" style={{ flex: 1 }}>
                          {app.name}
                        </span>
                        {health === 'building' ? <DisposablInlineLoader /> : null}
                        {health === 'error' ? (
                          <Glyph name="alert" size={13} color="var(--ds-error)" />
                        ) : null}
                        {isCurrent ? <Glyph name="check" size={13} color="var(--ds-ink)" /> : null}
                      </Menu.Item>
                    )
                  })}
                </Menu.Group>
                <Menu.Separator className="ds-menu-sep" />
              </>
            ) : null}
            <Menu.Item
              className="ds-menu-item"
              onClick={() => {
                hapticSelection()
                selectApp(null, true)
              }}
            >
              <Glyph name="apps" size={14} color="var(--ds-ink-secondary)" />
              <span style={{ flex: 1 }}>All apps</span>
              {apps.length > 0 ? (
                <span
                  className="ds-tabular"
                  style={{ fontSize: 11.5, color: 'var(--ds-ink-muted)' }}
                >
                  {apps.length}
                </span>
              ) : null}
            </Menu.Item>
            <Menu.Item
              className="ds-menu-item"
              onClick={() => {
                hapticImpact('light')
                startNewApp()
              }}
            >
              <Glyph name="plus" size={14} color="var(--ds-ink-secondary)" />
              <span style={{ flex: 1 }}>New app</span>
              {newShortcut ? <kbd className="ds-kbd">{newShortcut}</kbd> : null}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Root>

        {/* Primary Chat CTA right below App Selector */}
        <RailActionButton
          expanded={expanded}
          tooltip="New prompt"
          shortcut={chatShortcut}
          className="ds-btn ds-rail-tab ds-rail-cta"
          dataActive={isChatActive ? 'true' : undefined}
          ariaLabel="New prompt"
          ariaCurrent={isChatActive ? 'page' : undefined}
          onClick={() => {
            hapticImpact('light')
            setActiveTab('chat')
          }}
          width={expanded ? '100%' : 36}
        >
          <span className="ds-badge-host">
            <Glyph name="chat" size={16} filled={isChatActive} />
            {chatActive ? <span className="ds-dot-badge" /> : null}
          </span>
          {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>New prompt</span> : null}
          {expanded && chatShortcut ? <kbd className="ds-kbd">{chatShortcut}</kbd> : null}
        </RailActionButton>

        {/* Contextual App Sections Menu */}
        {activeApp ? (
          <nav aria-label={`${activeApp.name} sections`} className="ds-rail-app-nav">
            {appSections.map((sec) => {
              const active =
                isViewingApp &&
                (activeApp._id === selectedAppSlug || activeApp.slug === selectedAppSlug) &&
                appSection === sec.id
              return (
                <RailActionButton
                  key={sec.id}
                  expanded={expanded}
                  tooltip={sec.label}
                  className="ds-btn ds-rail-tab"
                  dataActive={active ? 'true' : undefined}
                  ariaLabel={sec.label}
                  ariaCurrent={active ? 'page' : undefined}
                  onClick={() => {
                    hapticSelection()
                    openAppSection(activeApp, sec.id)
                  }}
                >
                  <Glyph name={sec.icon} size={16} filled={active} />
                  {expanded ? (
                    <span className="ds-truncate" style={{ flex: 1, textAlign: 'left' }}>
                      {sec.label}
                    </span>
                  ) : null}
                </RailActionButton>
              )
            })}
          </nav>
        ) : (
          <nav aria-label="Workspace views" className="ds-rail-app-nav">
            <RailActionButton
              expanded={expanded}
              tooltip="All apps"
              className="ds-btn ds-rail-tab"
              dataActive={isAllAppsActive ? 'true' : undefined}
              ariaLabel="All apps"
              ariaCurrent={isAllAppsActive ? 'page' : undefined}
              onClick={() => {
                hapticSelection()
                selectApp(null, true)
              }}
            >
              <Glyph name="apps" size={16} filled={isAllAppsActive} />
              {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>All apps</span> : null}
            </RailActionButton>
          </nav>
        )}

        <div className="ds-rail-divider" role="separator" />

        {/* Secondary workspace link: Guides */}
        <nav aria-label="Resources" className="ds-col" style={{ gap: 2, width: '100%' }}>
          <RailActionButton
            expanded={expanded}
            tooltip="Guides"
            shortcut={guidesShortcut}
            className="ds-btn ds-rail-tab"
            dataActive={isGuidesActive ? 'true' : undefined}
            ariaLabel="Guides"
            ariaCurrent={isGuidesActive ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              setActiveTab('guides')
            }}
          >
            <Glyph name="guides" size={16} filled={isGuidesActive} />
            {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>Guides</span> : null}
            {expanded && guidesShortcut ? <kbd className="ds-kbd">{guidesShortcut}</kbd> : null}
          </RailActionButton>
        </nav>

        <div style={{ flex: 1 }} />

        {/* Calm Footer */}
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
              <Glyph name="split" size={16} filled={duoActive} />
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
                size={16}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              {isLowCredits ? <span className="ds-dot-badge" /> : null}
            </span>
            {expanded ? (
              <span className="ds-tabular" style={{ flex: 1, textAlign: 'left', fontSize: 13 }}>
                {credits !== null ? (
                  <RollingNumber
                    value={credits}
                    format={(v) => v.toLocaleString()}
                    suffix=" credits"
                  />
                ) : (
                  'Plans & credits'
                )}
              </span>
            ) : null}
          </RailActionButton>

          <RailActionButton
            expanded={expanded}
            tooltip="Connections"
            className="ds-btn ds-rail-tab"
            dataActive={isSettingsActive ? 'true' : undefined}
            ariaLabel="Account connections"
            ariaCurrent={isSettingsActive ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              setSettingsPageOpen(true)
            }}
          >
            <Glyph name="plug" size={16} filled={isSettingsActive} />
            {expanded ? <span style={{ flex: 1, textAlign: 'left' }}>Connections</span> : null}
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
              <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={16} />
              {expanded ? <span>{scheme === 'dark' ? 'Light mode' : 'Dark mode'}</span> : null}
            </RailActionButton>
          ) : null}

          {onOpenSettings ? (
            <RailActionButton
              expanded={expanded}
              tooltip={isAuthenticated ? 'Account' : 'Sign in'}
              shortcut={settingsShortcut}
              className="ds-btn ds-rail-tab"
              ariaLabel={isAuthenticated ? 'Account and settings' : 'Sign in'}
              onClick={onOpenSettings}
            >
              {isAuthenticated ? (
                <span className="ds-user-avatar is-sm" aria-hidden="true">
                  {initials || <Glyph name="user" size={13} />}
                </span>
              ) : (
                <Glyph name="user" size={16} />
              )}
              {expanded ? (
                <span className="ds-truncate" style={{ flex: 1, textAlign: 'left' }}>
                  {isAuthenticated ? 'Account' : 'Account'}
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
  const { activeTab } = useWorkspaceUI()
  const { chatActive } = useWorkspaceApps()
  const { setActiveTab, selectApp } = useWorkspaceActions()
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
  const { actions } = useWorkspaceUI()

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

export function AppSectionBar({
  app,
  value,
  onChange,
}: {
  app: AppItem
  value: AppSection
  onChange: (next: AppSection) => void
}) {
  const isOwner = (app.access ?? 'owner') === 'owner'
  if (!isOwner) return null
  const options: Array<{ value: AppSection; label: string }> = [
    { value: 'details', label: 'Details' },
    { value: 'settings', label: 'Secrets' },
  ]
  return (
    <div className="ds-app-section-bar">
      <Segmented
        aria-label={`${app.name} sections`}
        value={value}
        options={options}
        onChange={onChange}
      />
    </div>
  )
}

export function TopChromeBar({
  title,
  appContext,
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
  appContext?: AppItem | null
  duoActive: boolean
  canToggleDuo: boolean
  onToggleDuo: () => void
  showBack?: boolean
  onBack?: () => void
  showRailControls?: boolean
  noSafeTop?: boolean
  topPad?: number
}) {
  const { activeTab, actions, onOpenSettings } = useWorkspaceUI()
  const { apps } = useWorkspaceApps()
  const { credits, isAuthenticated, userLabel } = useWorkspaceBilling()
  const { setActiveTab, openPlans, setPreviewSheetOpen } = useWorkspaceActions()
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
    !appContext &&
    apps.length > 0 &&
    (canToggleDuo || (!duoActive && showRailControls && activeTab === 'chat'))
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
              padding: '0 8px 0 2px',
              borderRadius: 999,
              gap: 6,
              color: 'var(--ds-ink)',
              minWidth: 0,
            }}
          >
            <Glyph name="back" size={16} />
            {appContext ? (
              <>
                <AppGlyphTile
                  name={appContext.name}
                  slug={appContext.slug}
                  iconUrl={appContext.iconUrl}
                  size={22}
                />
                <span
                  className="ds-topbar-title"
                  style={isIpadTopTabs ? { maxWidth: 180 } : undefined}
                >
                  {appContext.name}
                </span>
              </>
            ) : (
              <span
                className="ds-topbar-title"
                style={isIpadTopTabs ? { maxWidth: 180 } : undefined}
              >
                {title}
              </span>
            )}
          </button>
        ) : (
          <h1 className={isIpadTopTabs ? 'ds-sr-only' : 'ds-topbar-title'}>{title}</h1>
        )}
      </div>

      <div className="ds-topbar-right">
        {appContext ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill ds-pill-sm"
            aria-label="New prompt in Chat"
            onClick={() => {
              hapticSelection()
              setActiveTab('chat')
            }}
            style={{ minHeight: 32, padding: '0 10px', gap: 5, fontSize: 12.5 }}
          >
            <Glyph name="chat" size={14} />
            <span>Chat</span>
          </button>
        ) : null}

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

        {showRailControls && !appContext && !onOpenSettings && canToggleScheme ? (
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

        {showRailControls && !appContext && !onOpenSettings ? (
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

        {!appContext ? actions : null}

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
