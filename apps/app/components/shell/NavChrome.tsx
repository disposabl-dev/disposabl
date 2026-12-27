import { Segmented } from '../ui/segmented'
import { platform, useCommand, useCommandShortcut, usePathname, useSafeAreaInsets } from 'one'
import { Menu, Tooltip } from 'one/ui'
import { useState, type ReactNode } from 'react'
import { hapticImpact, hapticSelection, readStorage, writeStorage } from '../../lib/native'
import { appHealth, type AppItem, type TabId } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { RollingNumber } from '@disposabl/kit/client/ui'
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

const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const KBD_CLASS =
  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-ds-border bg-ds-surface-2 px-1 font-mono text-[11px] leading-none font-normal text-ds-ink-muted'
const BADGE_HOST_CLASS = 'relative inline-flex shrink-0 items-center justify-center'
const DOT_BADGE_CLASS =
  'pointer-events-none absolute -top-0.5 -end-1 h-1.5 w-1.5 rounded-full bg-ds-coral-mark shadow-[0_0_0_1.5px_var(--ds-bg)]'
const MENU_POPUP_CLASS =
  'z-[70] min-w-[200px] rounded-xl border border-ds-border-strong bg-ds-elevated p-1 shadow-ds-md'
const MENU_ITEM_CLASS =
  'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-ds-ink box-border hover:bg-ds-hover data-[highlighted]:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const RAIL_TAB_BASE = cn(
  BTN_BASE,
  'relative min-h-8 min-w-9 rounded-lg border-0 bg-transparent px-2 text-[13px] font-medium text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink data-[active=true]:bg-ds-selected data-[active=true]:font-semibold data-[active=true]:text-ds-ink',
)
const TOPBAR_BASE =
  'sticky top-0 z-20 flex min-h-12 flex-row items-center justify-between gap-2 bg-ds-bg px-4 pt-[calc(8px+env(safe-area-inset-top,0px))] pb-2 box-border'
const TOPBAR_TITLE_BASE = 'm-0 truncate font-display leading-tight text-ds-ink'
const ICON_CIRCLE_SM = cn(
  BTN_BASE,
  'h-11 w-11 min-h-11 min-w-11 rounded-full sm:h-9 sm:w-9 sm:min-h-9 sm:min-w-9 sm:rounded-lg border border-ds-border bg-transparent p-0 text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink',
)

function RailActionButton({
  expanded,
  tooltip,
  shortcut,
  className,
  onClick,
  ariaLabel,
  ariaCurrent,
  dataActive,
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
  children: ReactNode
}) {
  if (expanded) {
    return (
      <button
        type="button"
        className={className}
        data-active={dataActive}
        aria-label={ariaLabel}
        aria-current={ariaCurrent}
        onClick={onClick}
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
      >
        {children}
      </Tooltip.Trigger>
      <Tooltip.Popup
        side="inline-end"
        sideOffset={8}
        className="z-[95] inline-flex items-center gap-1.5 rounded-md bg-ds-inverse px-2 py-1 text-xs leading-[1.3] font-medium text-ds-inverse-ink shadow-ds-md"
      >
        <span>{tooltip}</span>
        {shortcut ? <kbd className={KBD_CLASS}>{shortcut}</kbd> : null}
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

  const railTabClass = cn(RAIL_TAB_BASE, expanded ? 'justify-start' : 'justify-center')

  return (
    <Tooltip.Provider delay={400}>
      <aside
        className={cn(
          'sticky top-0 z-[25] flex h-dvh shrink-0 flex-col gap-1 border-e border-ds-border bg-ds-sidebar pt-[calc(12px+env(safe-area-inset-top,0px))] pb-3 box-border',
          expanded ? 'w-[248px] items-stretch px-3' : 'w-14 items-center px-2',
        )}
        data-expanded={expanded ? 'true' : undefined}
        aria-label="Workspace navigation"
      >
        {/* Top Row: Disposabl Logo + Collapse Toggle */}
        <div
          className={cn(
            'mb-1.5 flex w-full items-center gap-2',
            expanded ? 'flex-row justify-between px-1' : 'flex-col justify-center px-0',
          )}
        >
          <div className="inline-flex min-h-[34px] items-center gap-2 text-ds-ink">
            <DisposablMark size={22} />
            {expanded ? (
              <span className="text-[15px] font-semibold tracking-[-0.02em]">Disposabl</span>
            ) : null}
          </div>
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'h-[30px] w-[30px] min-h-[30px] min-w-[30px] rounded-lg border-0 bg-transparent p-0 text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
            )}
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={expanded}
            onClick={toggleSidebar}
          >
            <Glyph name="sidebar" size={15} />
          </button>
        </div>

        {/* App Selector Dropdown right below Disposabl logo */}
        <Menu.Root>
          <Menu.Trigger
            className={cn(
              BTN_BASE,
              'mb-1.5 rounded-[10px] border border-ds-border bg-ds-surface text-[13.5px] font-semibold text-ds-ink box-border hover:border-ds-border-strong hover:bg-ds-hover',
              expanded ? 'min-h-9 w-full justify-start px-2' : 'h-9 w-9 justify-center p-0',
            )}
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
                <span className="min-w-0 flex-1 truncate text-start">
                  {activeApp ? activeApp.name : 'All apps'}
                </span>
                <Glyph name="chevron-down" size={13} color="var(--ds-ink-muted)" />
              </>
            ) : null}
          </Menu.Trigger>
          <Menu.Popup side="bottom" align="start" sideOffset={6} className={MENU_POPUP_CLASS}>
            {apps.length > 0 ? (
              <>
                <Menu.Group>
                  <Menu.GroupLabel className="px-2 py-1 text-xs font-medium text-ds-ink-muted">
                    Apps
                  </Menu.GroupLabel>
                  {apps.map((app) => {
                    const isCurrent = activeApp?._id === app._id
                    const health = appHealth(app.deployments)
                    return (
                      <Menu.Item
                        key={app._id}
                        className={MENU_ITEM_CLASS}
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
                        <span className="min-w-0 flex-1 truncate">{app.name}</span>
                        {health === 'building' ? <DisposablInlineLoader /> : null}
                        {health === 'error' ? (
                          <Glyph name="alert" size={13} color="var(--ds-error)" />
                        ) : null}
                        {isCurrent ? <Glyph name="check" size={13} color="var(--ds-ink)" /> : null}
                      </Menu.Item>
                    )
                  })}
                </Menu.Group>
                <Menu.Separator className="mx-2 my-1 h-px bg-ds-border" />
              </>
            ) : null}
            <Menu.Item
              className={MENU_ITEM_CLASS}
              onClick={() => {
                hapticSelection()
                selectApp(null, true)
              }}
            >
              <Glyph name="apps" size={14} color="var(--ds-ink-secondary)" />
              <span className="flex-1">All apps</span>
              {apps.length > 0 ? (
                <span className="text-[11.5px] tabular-nums text-ds-ink-muted">{apps.length}</span>
              ) : null}
            </Menu.Item>
            <Menu.Item
              className={MENU_ITEM_CLASS}
              onClick={() => {
                hapticImpact('light')
                startNewApp()
              }}
            >
              <Glyph name="plus" size={14} color="var(--ds-ink-secondary)" />
              <span className="flex-1">New app</span>
              {newShortcut ? <kbd className={KBD_CLASS}>{newShortcut}</kbd> : null}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Root>

        {/* Primary Chat CTA right below App Selector */}
        <RailActionButton
          expanded={expanded}
          tooltip="New prompt"
          shortcut={chatShortcut}
          className={cn(
            railTabClass,
            'mb-2.5 min-h-9 border border-ds-border bg-ds-surface-2 font-medium text-ds-ink hover:border-ds-border-strong hover:bg-ds-hover data-[active=true]:border-ds-ink data-[active=true]:bg-ds-ink data-[active=true]:text-ds-bg',
            expanded ? 'w-full' : 'w-9',
          )}
          dataActive={isChatActive ? 'true' : undefined}
          ariaLabel="New prompt"
          ariaCurrent={isChatActive ? 'page' : undefined}
          onClick={() => {
            hapticImpact('light')
            setActiveTab('chat')
          }}
        >
          <span className={BADGE_HOST_CLASS}>
            <Glyph name="chat" size={16} filled={isChatActive} />
            {chatActive ? <span className={DOT_BADGE_CLASS} /> : null}
          </span>
          {expanded ? <span className="flex-1 text-start">New prompt</span> : null}
          {expanded && chatShortcut ? <kbd className={KBD_CLASS}>{chatShortcut}</kbd> : null}
        </RailActionButton>

        {/* Contextual App Sections Menu */}
        {activeApp ? (
          <nav aria-label={`${activeApp.name} sections`} className="flex w-full flex-col gap-0.5">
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
                  className={railTabClass}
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
                    <span className="min-w-0 flex-1 truncate text-start">{sec.label}</span>
                  ) : null}
                </RailActionButton>
              )
            })}
          </nav>
        ) : (
          <nav aria-label="Workspace views" className="flex w-full flex-col gap-0.5">
            <RailActionButton
              expanded={expanded}
              tooltip="All apps"
              className={railTabClass}
              dataActive={isAllAppsActive ? 'true' : undefined}
              ariaLabel="All apps"
              ariaCurrent={isAllAppsActive ? 'page' : undefined}
              onClick={() => {
                hapticSelection()
                selectApp(null, true)
              }}
            >
              <Glyph name="apps" size={16} filled={isAllAppsActive} />
              {expanded ? <span className="flex-1 text-start">All apps</span> : null}
            </RailActionButton>
          </nav>
        )}

        <div className="my-2.5 h-px w-full bg-ds-border" role="separator" />

        {/* Secondary workspace link: Guides */}
        <nav aria-label="Resources" className="flex w-full flex-col gap-0.5">
          <RailActionButton
            expanded={expanded}
            tooltip="Guides"
            shortcut={guidesShortcut}
            className={railTabClass}
            dataActive={isGuidesActive ? 'true' : undefined}
            ariaLabel="Guides"
            ariaCurrent={isGuidesActive ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              setActiveTab('guides')
            }}
          >
            <Glyph name="guides" size={16} filled={isGuidesActive} />
            {expanded ? <span className="flex-1 text-start">Guides</span> : null}
            {expanded && guidesShortcut ? <kbd className={KBD_CLASS}>{guidesShortcut}</kbd> : null}
          </RailActionButton>
        </nav>

        <div className="flex-1" />

        {/* Calm Footer */}
        <div className="mt-auto flex w-full flex-col gap-1 border-t border-ds-border pt-3">
          {canToggleDuo ? (
            <RailActionButton
              expanded={expanded}
              tooltip={duoActive ? 'Hide split preview' : 'Split preview'}
              shortcut={splitShortcut}
              className={railTabClass}
              dataActive={duoActive ? 'true' : undefined}
              ariaLabel={duoActive ? 'Hide split preview' : 'Show split preview'}
              onClick={onToggleDuo}
            >
              <Glyph name="split" size={16} filled={duoActive} />
              {expanded ? <span className="flex-1 text-start">Split preview</span> : null}
              {expanded && splitShortcut ? <kbd className={KBD_CLASS}>{splitShortcut}</kbd> : null}
            </RailActionButton>
          ) : null}

          <RailActionButton
            expanded={expanded}
            tooltip={credits !== null ? `${credits.toLocaleString()} credits` : 'Plans & credits'}
            className={cn(railTabClass, isLowCredits && 'text-ds-coral')}
            ariaLabel="Plans and credits"
            onClick={openPlans}
          >
            <span className={BADGE_HOST_CLASS}>
              <Glyph
                name="credit"
                size={16}
                color={isLowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
              />
              {isLowCredits ? <span className={DOT_BADGE_CLASS} /> : null}
            </span>
            {expanded ? (
              <span className="flex-1 text-start text-[13px] tabular-nums">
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
            className={railTabClass}
            dataActive={isSettingsActive ? 'true' : undefined}
            ariaLabel="Account connections"
            ariaCurrent={isSettingsActive ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              setSettingsPageOpen(true)
            }}
          >
            <Glyph name="plug" size={16} filled={isSettingsActive} />
            {expanded ? <span className="flex-1 text-start">Connections</span> : null}
          </RailActionButton>

          {!onOpenSettings && canToggleScheme ? (
            <RailActionButton
              expanded={expanded}
              tooltip={scheme === 'dark' ? 'Light mode' : 'Dark mode'}
              className={railTabClass}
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
              className={railTabClass}
              ariaLabel={isAuthenticated ? 'Account and settings' : 'Sign in'}
              onClick={onOpenSettings}
            >
              {isAuthenticated ? (
                <span
                  className="inline-flex h-6 w-6 min-h-6 min-w-6 shrink-0 items-center justify-center rounded-full border border-ds-border-strong bg-ds-surface-2 text-[11px] font-semibold text-ds-ink"
                  aria-hidden="true"
                >
                  {initials || <Glyph name="user" size={13} />}
                </span>
              ) : (
                <Glyph name="user" size={16} />
              )}
              {expanded ? (
                <span className="min-w-0 flex-1 truncate text-start">Account</span>
              ) : null}
              {expanded && settingsShortcut ? (
                <kbd className={KBD_CLASS}>{settingsShortcut}</kbd>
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
    <nav
      className="flex w-full shrink-0 flex-row items-center justify-around border-t border-ds-border bg-ds-bg px-2 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom,0px))] box-border"
      aria-label="Primary navigation"
    >
      {NAV_TABS.map((tab) => {
        const active = activeTab === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            className={cn(
              BTN_BASE,
              'min-h-11 flex-1 flex-col gap-[3px] rounded-[10px] border-0 bg-transparent text-ds-ink-muted data-[active=true]:text-ds-ink',
            )}
            data-active={active ? 'true' : undefined}
            aria-label={tab.label}
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              if (tab.id === 'apps' && activeTab === 'apps') selectApp(null, true)
              else setActiveTab(tab.id)
            }}
          >
            <span className={BADGE_HOST_CLASS}>
              <Glyph name={tab.icon} size={19} filled={active} />
              {tab.id === 'chat' && chatActive && !active ? (
                <span className={DOT_BADGE_CLASS} />
              ) : null}
            </span>
            <span className="text-[10.5px] leading-none font-semibold">{tab.label}</span>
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
      <header className={TOPBAR_BASE}>
        <div className="flex min-w-0 flex-row items-center gap-2">
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'gap-1.5 rounded-lg border-0 bg-transparent ps-1 pe-2 text-ds-ink hover:bg-ds-hover',
              platform === 'ios' || platform === 'android' ? 'min-h-11' : 'min-h-8',
            )}
            aria-label={`Back to ${title}`}
            onClick={onBack}
          >
            <Glyph name="back" size={16} />
            <span className={cn(TOPBAR_TITLE_BASE, 'text-base font-semibold')}>{title}</span>
          </button>
        </div>
        <div className="flex min-w-0 flex-row items-center gap-2">{actions}</div>
      </header>
    )
  }

  if (splitPaneHeader) {
    return (
      <header className={cn(TOPBAR_BASE, 'h-12 border-b border-ds-border')}>
        <div className="flex min-w-0 flex-row items-center gap-2">
          <span className="text-[13.5px] font-semibold text-ds-ink">{title}</span>
        </div>
        <div className="flex min-w-0 flex-row items-center gap-2">{actions}</div>
      </header>
    )
  }

  if (!actions) return null
  return (
    <div className="flex min-h-12 shrink-0 items-center justify-end gap-2 px-3.5 py-0.5 box-border">
      {actions}
    </div>
  )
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
    <div className="shrink-0 border-b border-ds-border bg-ds-bg px-4 pt-1.5 pb-2.5">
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
  const titleClass = cn(
    TOPBAR_TITLE_BASE,
    platform === 'android' ? 'text-xl font-medium' : 'text-base font-semibold',
    isIpadTopTabs && 'max-w-[180px]',
  )
  const headerDynamicStyle =
    typeof topPad === 'number' || (!isIpadTopTabs && duoRightClearance !== 16)
      ? {
          ...(typeof topPad === 'number' ? { paddingTop: topPad } : null),
          ...(!isIpadTopTabs && duoRightClearance !== 16
            ? { paddingRight: duoRightClearance }
            : null),
        }
      : undefined

  return (
    <header
      className={cn(
        'sticky top-0 z-20 flex flex-row items-center justify-between gap-2 pb-2 box-border',
        isIpadTopTabs
          ? 'min-h-[58px] border-b-0 bg-transparent px-[18px]'
          : cn(platform === 'android' ? 'min-h-16' : 'min-h-12', 'bg-ds-bg px-4'),
        typeof topPad !== 'number' &&
          (noSafeTop ? 'pt-2' : 'pt-[calc(8px+env(safe-area-inset-top,0px))]'),
      )}
      style={headerDynamicStyle}
    >
      <div className="flex min-w-0 flex-row items-center gap-2">
        {showBack && onBack ? (
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'min-w-0 gap-1.5 rounded-full border-0 bg-transparent ps-0.5 pe-2 text-ds-ink hover:bg-ds-hover',
              platform === 'ios' || platform === 'android' ? 'min-h-11' : 'min-h-9',
            )}
            aria-label={`Back to ${title}`}
            onClick={onBack}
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
                <span className={titleClass}>{appContext.name}</span>
              </>
            ) : (
              <span className={titleClass}>{title}</span>
            )}
          </button>
        ) : (
          <h1 className={isIpadTopTabs ? 'sr-only' : titleClass}>{title}</h1>
        )}
      </div>

      <div className="flex min-w-0 flex-row items-center gap-2">
        {appContext ? (
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'min-h-8 gap-[5px] rounded-lg border border-ds-border bg-ds-surface-2 px-2.5 text-[12.5px] font-medium text-ds-ink hover:bg-ds-surface-3',
            )}
            aria-label="New prompt in Chat"
            onClick={() => {
              hapticSelection()
              setActiveTab('chat')
            }}
          >
            <Glyph name="chat" size={14} />
            <span>Chat</span>
          </button>
        ) : null}

        {showPreviewToggle ? (
          <button
            type="button"
            className={cn(
              ICON_CIRCLE_SM,
              duoActive &&
                'border-transparent bg-ds-inverse text-ds-inverse-ink hover:bg-ds-inverse hover:text-ds-inverse-ink hover:opacity-90',
            )}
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
            className={ICON_CIRCLE_SM}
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
            className={cn(
              ICON_CIRCLE_SM,
              isLowCredits && 'border-ds-coral bg-ds-coral-soft text-ds-coral',
            )}
            aria-label="Plans and credits"
            onClick={openPlans}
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
            className={
              isAuthenticated
                ? cn(
                    BTN_BASE,
                    'h-11 w-11 min-h-11 min-w-11 sm:h-9 sm:w-9 sm:min-h-9 sm:min-w-9 rounded-full border border-ds-border-strong bg-ds-surface-2 p-0 text-xs font-semibold text-ds-ink hover:bg-ds-hover',
                  )
                : ICON_CIRCLE_SM
            }
            aria-label={isAuthenticated ? 'Account and settings' : 'Settings'}
            onClick={onOpenSettings}
          >
            <span className={BADGE_HOST_CLASS}>
              {isAuthenticated ? (
                initials ? (
                  <span>{initials}</span>
                ) : (
                  <Glyph name="user" size={16} />
                )
              ) : (
                <Glyph name="settings" size={16} />
              )}
              {isLowCredits ? <span className={DOT_BADGE_CLASS} /> : null}
            </span>
          </button>
        ) : null}
      </div>
    </header>
  )
}
