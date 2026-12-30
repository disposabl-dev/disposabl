import { RollingNumber } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { platform, useCommand, useCommandShortcut, usePathname, useSafeAreaInsets } from 'one'
import { Menu, Tooltip } from 'one/ui'
import { useState, type ReactNode } from 'react'
import { hapticImpact, hapticSelection, readStorage, writeStorage } from '../../lib/native'
import { appHealth, type AppItem, type TabId } from '../../lib/types'
import type { AppSection } from '../../lib/urlSync'
import { useAppScheme } from '../../lib/useScheme'
import { AppGlyphTile, DisposablInlineLoader, DisposablMark } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { useWidthAtLeast } from '../duo/useDuoLayout'
import { Segmented } from '../ui/segmented'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
  useWorkspaceUI,
} from './WorkspaceContext'

const SIDEBAR_PREF_KEY = 'disposabl.sidebar.expanded'
const NAV_TABS: ReadonlyArray<readonly [TabId, string, GlyphName]> = [
  ['chat', 'Chat', 'chat'],
  ['apps', 'Apps', 'apps'],
  ['guides', 'Guides', 'guides'],
]
const APP_SECTION_OPTIONS: Array<{ value: AppSection; label: string }> = [
  { value: 'details', label: 'Details' },
  { value: 'settings', label: 'Secrets' },
]

const BTN =
  'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const KBD =
  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-ds-border bg-ds-surface-2 px-1 font-mono text-[11px] leading-none font-normal text-ds-ink-muted'
const BADGE_HOST = 'relative inline-flex shrink-0 items-center justify-center'
const DOT =
  'pointer-events-none absolute -top-0.5 -end-1 h-1.5 w-1.5 rounded-full bg-ds-coral-mark shadow-[0_0_0_1.5px_var(--ds-bg)]'
const DOT_LIVE =
  'pointer-events-none absolute -top-0.5 -end-1 h-1.5 w-1.5 rounded-full bg-ds-emerald shadow-[0_0_0_1.5px_var(--ds-bg)]'
const MENU_ITEM =
  'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-2 text-start text-[13px] font-medium text-ds-ink box-border hover:bg-ds-hover data-[highlighted]:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const RAIL_TAB = cn(
  BTN,
  'relative min-h-8 min-w-9 rounded-lg border-0 bg-transparent px-2 text-[13px] font-medium text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink data-[active=true]:bg-ds-selected data-[active=true]:font-semibold data-[active=true]:text-ds-ink',
)
const TOPBAR =
  'sticky top-0 z-20 flex min-h-12 flex-row items-center justify-between gap-2 bg-ds-bg px-4 pt-[calc(8px+env(safe-area-inset-top,0px))] pb-2 box-border'
const TOP_ICON_SIZE =
  platform === 'android'
    ? 'h-12 w-12 min-h-12 min-w-12 rounded-full'
    : platform === 'macos'
      ? 'h-9 w-9 min-h-9 min-w-9 rounded-lg'
      : 'h-11 w-11 min-h-11 min-w-11 rounded-full'
const ICON_CIRCLE = cn(
  BTN,
  TOP_ICON_SIZE,
  'border border-ds-border bg-transparent p-0 text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink',
)

type RailItemSpec = {
  key?: string
  label: string
  tip?: string
  aria?: string
  icon?: GlyphName
  iconColor?: string
  leading?: ReactNode
  labelNode?: ReactNode
  dot?: boolean
  dotTone?: 'coral' | 'live'
  kbd?: string
  active?: boolean
  page?: boolean
  cls?: string
  onClick: () => void
}

function renderRailItem(expanded: boolean, p: RailItemSpec) {
  const triggerProps = {
    className: cn(RAIL_TAB, expanded ? 'justify-start' : 'justify-center', p.cls),
    'data-active': p.active ? ('true' as const) : undefined,
    'aria-label': p.aria ?? p.label,
    'aria-current': p.active && p.page !== false ? ('page' as const) : undefined,
    onClick: p.onClick,
  }
  const content = (
    <>
      <span className={BADGE_HOST}>
        {p.leading ??
          (p.icon ? <Glyph name={p.icon} size={16} filled={p.active} color={p.iconColor} /> : null)}
        {p.dot && <span className={p.dotTone === 'live' ? DOT_LIVE : DOT} />}
      </span>
      {expanded &&
        (p.labelNode ?? <span className="min-w-0 flex-1 truncate text-start">{p.label}</span>)}
      {expanded && p.kbd && <kbd className={KBD}>{p.kbd}</kbd>}
    </>
  )
  if (expanded)
    return (
      <button key={p.key ?? p.label} type="button" {...triggerProps}>
        {content}
      </button>
    )
  return (
    <Tooltip.Root key={p.key ?? p.label}>
      <Tooltip.Trigger {...triggerProps}>{content}</Tooltip.Trigger>
      <Tooltip.Popup
        side="inline-end"
        sideOffset={8}
        className="z-[95] inline-flex items-center gap-1.5 rounded-md bg-ds-inverse px-2 py-1 text-xs leading-[1.3] font-medium text-ds-inverse-ink shadow-ds-md"
      >
        <span>{p.tip ?? p.label}</span>
        {p.kbd && <kbd className={KBD}>{p.kbd}</kbd>}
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
  return (parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : base.slice(0, 2)).toUpperCase()
}

export function DesktopRail({
  duoActive,
  canToggleDuo,
  onToggleDuo,
}: {
  duoActive: boolean
  canToggleDuo: boolean
  onToggleDuo: () => void
}) {
  const { activeTab, onOpenSettings, settingsPageOpen } = useWorkspaceUI()
  const { apps, activeApp, selectedAppSlug, appSection, chatActive, sandboxCanvas } =
    useWorkspaceApps()
  const { credits, isAuthenticated, userLabel } = useWorkspaceBilling()
  const { setActiveTab, selectApp, openAppSection, startNewApp, openPlans, setSettingsPageOpen } =
    useWorkspaceActions()
  const pathname = usePathname()
  const isSettings = settingsPageOpen || pathname === '/settings'
  const initials = getUserInitials(userLabel)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const wideDesktop = useWidthAtLeast(1040)
  const [userPref, setUserPref] = useState<boolean | null>(() => {
    const raw = readStorage(SIDEBAR_PREF_KEY)
    return raw === '1' ? true : raw === '0' ? false : null
  })
  const expanded = userPref ?? (platform === 'macos' || wideDesktop)

  const newKbd = useCommandShortcut('app.new')
  const chatKbd = useCommandShortcut('nav.chat')
  const guidesKbd = useCommandShortcut('nav.guides')
  const splitKbd = useCommandShortcut('view.split')
  const settingsKbd = useCommandShortcut('nav.settings')

  const toggleSidebar = () => {
    hapticSelection()
    const next = !expanded
    setUserPref(next)
    writeStorage(SIDEBAR_PREF_KEY, next ? '1' : '0')
  }
  useCommand('view.sidebar', toggleSidebar)

  const lowCredits = credits !== null && credits <= 50
  const isChat = !isSettings && activeTab === 'chat'
  const isGuides = !isSettings && activeTab === 'guides'
  const isAllApps = !isSettings && activeTab === 'apps' && !selectedAppSlug
  const isViewingApp = !isSettings && activeTab === 'apps' && Boolean(selectedAppSlug)
  const item = (spec: RailItemSpec) => renderRailItem(expanded, spec)

  const appSections: Array<readonly [AppSection, string, GlyphName]> = [
    ['details', 'Details', 'apps'],
    ...((activeApp?.access ?? 'owner') === 'owner'
      ? [['settings', 'Secrets & Settings', 'lock'] as const]
      : []),
  ]

  return (
    <Tooltip.Provider delay={400}>
      <aside
        className={cn(
          'sticky top-0 z-[25] flex h-dvh min-h-0 shrink-0 flex-col gap-1 overflow-x-hidden overflow-y-auto border-e border-ds-border bg-ds-sidebar pt-[calc(12px+env(safe-area-inset-top,0px))] pb-3 box-border',
          expanded ? 'w-[248px] items-stretch px-3' : 'w-14 items-center px-2',
        )}
        data-expanded={expanded ? 'true' : undefined}
        aria-label="Workspace navigation"
      >
        <div
          className={cn(
            'mb-1 flex w-full shrink-0 items-center',
            expanded ? 'flex-row justify-between gap-2 px-1' : 'flex-col justify-center gap-1',
          )}
        >
          <div className="inline-flex min-h-8 items-center gap-2 text-ds-ink">
            <DisposablMark size={22} />
            {expanded && (
              <span className="text-[15px] font-semibold tracking-[-0.02em]">Disposabl</span>
            )}
          </div>
          <button
            type="button"
            className={cn(
              BTN,
              'h-[30px] w-[30px] rounded-lg border-0 bg-transparent p-0 text-ds-ink-muted hover:bg-ds-hover hover:text-ds-ink',
            )}
            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={expanded}
            onClick={toggleSidebar}
          >
            <Glyph name="sidebar" size={15} />
          </button>
        </div>

        <Menu.Root>
          <Menu.Trigger
            className={cn(
              BTN,
              'mb-1 rounded-[10px] border border-ds-border bg-ds-surface text-[13.5px] font-semibold text-ds-ink box-border hover:border-ds-border-strong hover:bg-ds-hover',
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
            {expanded && (
              <>
                <span className="min-w-0 flex-1 truncate text-start">
                  {activeApp ? activeApp.name : 'All apps'}
                </span>
                <Glyph name="chevron-down" size={13} color="var(--ds-ink-muted)" />
              </>
            )}
          </Menu.Trigger>
          <Menu.Popup
            side="bottom"
            align="start"
            sideOffset={6}
            className="z-[70] min-w-[200px] rounded-xl border border-ds-border-strong bg-ds-elevated p-1 shadow-ds-md"
          >
            {apps.length > 0 && (
              <>
                <Menu.Group>
                  <Menu.GroupLabel className="px-2 py-1 text-xs font-medium text-ds-ink-muted">
                    Apps
                  </Menu.GroupLabel>
                  {apps.map((app) => {
                    const health = appHealth(app.deployments)
                    return (
                      <Menu.Item
                        key={app._id}
                        className={MENU_ITEM}
                        onClick={() => {
                          hapticSelection()
                          openAppSection(app, isViewingApp ? appSection : 'details')
                        }}
                      >
                        <AppGlyphTile
                          name={app.name}
                          slug={app.slug}
                          iconUrl={app.iconUrl}
                          size={18}
                        />
                        <span className="min-w-0 flex-1 truncate">{app.name}</span>
                        {health === 'building' && <DisposablInlineLoader />}
                        {health === 'error' && (
                          <Glyph name="alert" size={13} color="var(--ds-error)" />
                        )}
                        {activeApp?._id === app._id && (
                          <Glyph name="check" size={13} color="var(--ds-ink)" />
                        )}
                      </Menu.Item>
                    )
                  })}
                </Menu.Group>
                <Menu.Separator className="mx-2 my-1 h-px bg-ds-border" />
              </>
            )}
            <Menu.Item
              className={MENU_ITEM}
              onClick={() => {
                hapticSelection()
                selectApp(null, true)
              }}
            >
              <Glyph name="apps" size={14} color="var(--ds-ink-secondary)" />
              <span className="flex-1">All apps</span>
              {apps.length > 0 && (
                <span className="text-[11.5px] tabular-nums text-ds-ink-muted">{apps.length}</span>
              )}
            </Menu.Item>
            <Menu.Item
              className={MENU_ITEM}
              onClick={() => {
                hapticImpact('light')
                startNewApp()
              }}
            >
              <Glyph name="plus" size={14} color="var(--ds-ink-secondary)" />
              <span className="flex-1">New app</span>
              {newKbd && <kbd className={KBD}>{newKbd}</kbd>}
            </Menu.Item>
          </Menu.Popup>
        </Menu.Root>

        {item({
          icon: 'chat',
          label: 'New prompt',
          kbd: chatKbd,
          active: isChat,
          dot: chatActive,
          cls: cn(
            'mb-2 min-h-9 border border-ds-border bg-ds-surface-2 font-medium text-ds-ink hover:border-ds-border-strong hover:bg-ds-hover data-[active=true]:border-ds-ink data-[active=true]:bg-ds-ink data-[active=true]:text-ds-bg',
            expanded ? 'w-full' : 'w-9',
          ),
          onClick: () => {
            hapticImpact('light')
            setActiveTab('chat')
          },
        })}

        <nav
          aria-label={activeApp ? `${activeApp.name} sections` : 'Workspace views'}
          className="flex w-full shrink-0 flex-col gap-0.5"
        >
          {activeApp
            ? appSections.map(([id, label, icon]) =>
                item({
                  key: id,
                  icon,
                  label,
                  active:
                    isViewingApp &&
                    (activeApp._id === selectedAppSlug || activeApp.slug === selectedAppSlug) &&
                    appSection === id,
                  onClick: () => {
                    hapticSelection()
                    openAppSection(activeApp, id)
                  },
                }),
              )
            : item({
                icon: 'apps',
                label: 'All apps',
                active: isAllApps,
                onClick: () => {
                  hapticSelection()
                  selectApp(null, true)
                },
              })}
        </nav>

        <div className="my-1 h-px w-full shrink-0 bg-ds-border" role="separator" />

        <nav aria-label="Resources" className="flex w-full shrink-0 flex-col gap-0.5">
          {item({
            icon: 'guides',
            label: 'Guides',
            kbd: guidesKbd,
            active: isGuides,
            onClick: () => {
              hapticSelection()
              setActiveTab('guides')
            },
          })}
        </nav>

        <div className="mt-auto flex w-full shrink-0 flex-col gap-1 border-t border-ds-border pt-2">
          {canToggleDuo &&
            item({
              icon: 'split',
              label: 'Preview',
              labelNode: sandboxCanvas.running ? (
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-start">
                  <span className="truncate">Preview</span>
                  <span className="shrink-0 rounded-full border border-ds-border-strong bg-ds-surface px-2 py-0.5 text-[11px] leading-tight font-medium text-ds-ink-secondary">
                    Canvas
                  </span>
                </span>
              ) : undefined,
              tip: sandboxCanvas.running
                ? duoActive
                  ? 'Hide Canvas preview'
                  : 'Preview (Canvas live)'
                : duoActive
                  ? 'Hide preview'
                  : 'Preview live app',
              aria: sandboxCanvas.running
                ? duoActive
                  ? 'Hide Canvas preview'
                  : 'Show Canvas preview'
                : duoActive
                  ? 'Hide preview'
                  : 'Show live app preview',
              dot: sandboxCanvas.running,
              dotTone: 'live',
              kbd: splitKbd,
              active: duoActive,
              page: false,
              onClick: onToggleDuo,
            })}
          {item({
            icon: 'credit',
            iconColor: lowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)',
            label: 'Plans & credits',
            tip: credits !== null ? `${credits.toLocaleString()} credits` : 'Plans & credits',
            aria: 'Plans and credits',
            dot: lowCredits,
            cls: lowCredits ? 'text-ds-coral' : undefined,
            onClick: openPlans,
            labelNode: (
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
            ),
          })}
          {item({
            icon: 'plug',
            label: 'Connections',
            aria: 'Account connections',
            active: isSettings,
            onClick: () => {
              hapticSelection()
              setSettingsPageOpen(true)
            },
          })}
          {!onOpenSettings &&
            canToggleScheme &&
            item({
              icon: scheme === 'dark' ? 'sun' : 'moon',
              label: scheme === 'dark' ? 'Light mode' : 'Dark mode',
              aria: scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
              onClick: () => {
                hapticSelection()
                setScheme(scheme === 'dark' ? 'light' : 'dark')
              },
            })}
          {onOpenSettings &&
            item({
              label: 'Account',
              tip: isAuthenticated ? 'Account' : 'Sign in',
              aria: isAuthenticated ? 'Account and settings' : 'Sign in',
              kbd: settingsKbd,
              onClick: onOpenSettings,
              leading: isAuthenticated ? (
                <span
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-ds-border-strong bg-ds-surface-2 text-[11px] font-semibold text-ds-ink"
                  aria-hidden="true"
                >
                  {initials || <Glyph name="user" size={13} />}
                </span>
              ) : (
                <Glyph name="user" size={16} />
              ),
            })}
        </div>
      </aside>
    </Tooltip.Provider>
  )
}

export function WebFlushTabBar() {
  const { activeTab } = useWorkspaceUI()
  const { chatActive } = useWorkspaceApps()
  const { setActiveTab, selectApp } = useWorkspaceActions()
  return (
    <nav
      className="flex w-full shrink-0 flex-row items-center justify-around border-t border-ds-border bg-ds-bg px-2 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom,0px))] box-border"
      aria-label="Primary navigation"
    >
      {NAV_TABS.map(([id, label, icon]) => {
        const active = activeTab === id
        return (
          <button
            key={id}
            type="button"
            className={cn(
              BTN,
              'min-h-11 flex-1 flex-col gap-[3px] rounded-[10px] border-0 bg-transparent text-ds-ink-muted data-[active=true]:text-ds-ink',
            )}
            data-active={active ? 'true' : undefined}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            onClick={() => {
              hapticSelection()
              if (id === 'apps' && activeTab === 'apps') selectApp(null, true)
              else setActiveTab(id)
            }}
          >
            <span className={BADGE_HOST}>
              <Glyph name={icon} size={19} filled={active} />
              {id === 'chat' && chatActive && !active && <span className={DOT} />}
            </span>
            <span className="text-[10.5px] leading-none font-semibold">{label}</span>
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
      <header className={TOPBAR}>
        <button
          type="button"
          className={cn(
            BTN,
            'gap-1.5 rounded-lg border-0 bg-transparent ps-1 pe-2 text-ds-ink hover:bg-ds-hover',
            platform === 'android' ? 'min-h-12' : platform === 'ios' ? 'min-h-11' : 'min-h-8',
          )}
          aria-label={`Back to ${title}`}
          onClick={onBack}
        >
          <Glyph name="back" size={16} />
          <span className="m-0 truncate font-display text-base leading-tight font-semibold text-ds-ink">
            {title}
          </span>
        </button>
        <div className="flex min-w-0 flex-row items-center gap-2">{actions}</div>
      </header>
    )
  }
  if (splitPaneHeader) {
    return (
      <header className={cn(TOPBAR, 'h-12 border-b border-ds-border')}>
        <span className="text-[13.5px] font-semibold text-ds-ink">{title}</span>
        <div className="flex min-w-0 flex-row items-center gap-2">{actions}</div>
      </header>
    )
  }
  return actions ? (
    <div className="flex min-h-12 shrink-0 items-center justify-end gap-2 px-3.5 py-0.5 box-border">
      {actions}
    </div>
  ) : null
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
  if ((app.access ?? 'owner') !== 'owner') return null
  return (
    <div className="shrink-0 border-b border-ds-border bg-ds-bg px-4 pt-1.5 pb-2.5">
      <Segmented
        aria-label={`${app.name} sections`}
        value={value}
        options={APP_SECTION_OPTIONS}
        onChange={onChange}
      />
    </div>
  )
}

const TopIconBtn = ({
  cls,
  label,
  onClick,
  children,
}: {
  cls?: string
  label: string
  onClick: () => void
  children: ReactNode
}) => (
  <button type="button" className={cn(ICON_CIRCLE, cls)} aria-label={label} onClick={onClick}>
    {children}
  </button>
)

export function TopChromeBar(p: {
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
  const { apps, sandboxCanvas } = useWorkspaceApps()
  const { credits, isAuthenticated, userLabel } = useWorkspaceBilling()
  const { setActiveTab, openPlans, setPreviewSheetOpen } = useWorkspaceActions()
  const initials = getUserInitials(userLabel)
  const insets = useSafeAreaInsets()
  const isRegularWidth = useWidthAtLeast(768)
  const { value: scheme, set: setScheme, canToggle: canToggleScheme } = useAppScheme()
  const showRail = p.showRailControls ?? true
  const isIpadTopTabs = platform === 'ios' && !p.duoActive && isRegularWidth
  const duoRight =
    platform === 'ios' && !p.duoActive && insets.right >= 12 ? Math.max(58, insets.right + 44) : 16
  const mobileChatOverlayActive =
    sandboxCanvas.running && !p.canToggleDuo && !p.duoActive && activeTab === 'chat'
  const showPreview =
    !p.appContext &&
    !mobileChatOverlayActive &&
    (sandboxCanvas.running || apps.length > 0) &&
    (p.canToggleDuo || (!p.duoActive && showRail && activeTab === 'chat'))
  const lowCredits = credits !== null && credits <= 50
  const titleCls = cn(
    'm-0 truncate font-display leading-tight text-ds-ink',
    platform === 'android' ? 'text-xl font-medium' : 'text-base font-semibold',
    isIpadTopTabs && 'max-w-[180px]',
  )
  const style =
    typeof p.topPad === 'number' || (!isIpadTopTabs && duoRight !== 16)
      ? {
          ...(typeof p.topPad === 'number' && { paddingTop: p.topPad }),
          ...(!isIpadTopTabs && duoRight !== 16 && { paddingRight: duoRight }),
        }
      : undefined

  return (
    <header
      className={cn(
        'sticky top-0 z-20 flex flex-row items-center justify-between gap-2 pb-2 box-border',
        isIpadTopTabs
          ? 'min-h-[58px] border-b-0 bg-transparent px-[18px]'
          : cn(platform === 'android' ? 'min-h-16' : 'min-h-12', 'bg-ds-bg px-4'),
        typeof p.topPad !== 'number' &&
          (p.noSafeTop ? 'pt-2' : 'pt-[calc(8px+env(safe-area-inset-top,0px))]'),
      )}
      style={style}
    >
      <div className="flex min-w-0 flex-row items-center gap-2">
        {p.showBack && p.onBack ? (
          <button
            type="button"
            className={cn(
              BTN,
              'min-w-0 gap-1.5 rounded-full border-0 bg-transparent ps-0.5 pe-2 text-ds-ink hover:bg-ds-hover',
              platform === 'android'
                ? 'min-h-12'
                : platform === 'macos'
                  ? 'min-h-9'
                  : 'min-h-11',
            )}
            aria-label={`Back to ${p.title}`}
            onClick={p.onBack}
          >
            <Glyph name="back" size={16} />
            {p.appContext && (
              <AppGlyphTile
                name={p.appContext.name}
                slug={p.appContext.slug}
                iconUrl={p.appContext.iconUrl}
                size={22}
              />
            )}
            <span className={titleCls}>{p.appContext ? p.appContext.name : p.title}</span>
          </button>
        ) : (
          <h1 className={isIpadTopTabs ? 'sr-only' : titleCls}>{p.title}</h1>
        )}
      </div>

      <div className="flex min-w-0 flex-row items-center gap-2">
        {p.appContext && (
          <button
            type="button"
            className={cn(
              BTN,
              'gap-[5px] rounded-lg border border-ds-border bg-ds-surface-2 px-2.5 text-[12.5px] font-medium text-ds-ink hover:bg-ds-surface-3',
              platform === 'android'
                ? 'min-h-12'
                : platform === 'macos'
                  ? 'min-h-8'
                  : 'min-h-11',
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
        )}
        {showPreview && (
          <TopIconBtn
            cls={
              p.duoActive
                ? 'border-transparent bg-ds-inverse text-ds-inverse-ink hover:bg-ds-inverse hover:text-ds-inverse-ink hover:opacity-90'
                : undefined
            }
            label={
              p.canToggleDuo
                ? p.duoActive
                  ? 'Close preview'
                  : sandboxCanvas.running
                    ? 'Open Canvas preview'
                    : 'Open live app preview'
                : sandboxCanvas.running
                  ? 'Open Canvas preview'
                  : 'Open live app preview'
            }
            onClick={() => {
              hapticSelection()
              if (p.canToggleDuo) p.onToggleDuo()
              else setPreviewSheetOpen(true)
            }}
          >
            <span className={BADGE_HOST}>
              <Glyph name="split" size={16} filled={p.duoActive} />
              {sandboxCanvas.running && !p.duoActive && <span className={DOT_LIVE} />}
            </span>
          </TopIconBtn>
        )}
        {showRail && !p.appContext && !onOpenSettings && canToggleScheme && (
          <TopIconBtn
            label={scheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={() => {
              hapticSelection()
              setScheme(scheme === 'dark' ? 'light' : 'dark')
            }}
          >
            <Glyph name={scheme === 'dark' ? 'sun' : 'moon'} size={16} />
          </TopIconBtn>
        )}
        {showRail && !p.appContext && !onOpenSettings && (
          <TopIconBtn
            cls={lowCredits ? 'border-ds-coral bg-ds-coral-soft text-ds-coral' : undefined}
            label="Plans and credits"
            onClick={openPlans}
          >
            <Glyph
              name="credit"
              size={16}
              color={lowCredits ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)'}
            />
          </TopIconBtn>
        )}
        {!p.appContext && actions}
        {showRail && onOpenSettings && (
          <button
            type="button"
            className={
              isAuthenticated
                ? cn(
                    BTN,
                    TOP_ICON_SIZE,
                    'rounded-full border border-ds-border-strong bg-ds-surface-2 p-0 text-xs font-semibold text-ds-ink hover:bg-ds-hover',
                  )
                : ICON_CIRCLE
            }
            aria-label={isAuthenticated ? 'Account and settings' : 'Settings'}
            onClick={onOpenSettings}
          >
            <span className={BADGE_HOST}>
              {isAuthenticated ? (
                initials ? (
                  <span>{initials}</span>
                ) : (
                  <Glyph name="user" size={16} />
                )
              ) : (
                <Glyph name="settings" size={16} />
              )}
              {lowCredits && <span className={DOT} />}
            </span>
          </button>
        )}
      </div>
    </header>
  )
}
