import '../theme.css'
import { platform, Slot, Tabs, useCommand, usePathname, useRouter } from 'one'
import { Scroll, Sheet } from 'one/ui'
import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from 'react'
import type { TabId } from '../../lib/types'
import { useAppScheme } from '../../lib/useScheme'
import { Glyph } from '../design/Icons'
import { DuoContainer } from '../duo/DuoContainer'
import { DuoRootProvider } from '../duo/DuoRootProvider'
import { useDuoLayout, useWidthAtLeast, type DuoLayoutState } from '../duo/useDuoLayout'
import { GUIDE_STORIES } from '../guides/catalog'
import { WorkspaceRightPanel } from '../duo/WorkspaceRightPanel'
import { DesktopRail, DesktopTopBar, TopChromeBar, WebFlushTabBar } from './NavChrome'
import { PlansModal } from './PlansModal'
import { WorkspaceProvider, useWorkspace } from './WorkspaceContext'

const LazyStoryPlayer = lazy(() =>
  import('../guides/StoryPlayer').then((m) => ({ default: m.StoryPlayer })),
)
const LazyNewAppModal = lazy(() =>
  import('../apps/InstallModals').then((m) => ({ default: m.NewAppModal })),
)

const DuoStateContext = createContext<DuoLayoutState | null>(null)

export function useDuoState(): DuoLayoutState {
  const ctx = useContext(DuoStateContext)
  if (!ctx) throw new Error('useDuoState must be used inside WorkspaceShell')
  return ctx
}

function tabFromPath(pathname: string): TabId {
  if (pathname === '/chat' || pathname.startsWith('/chat/')) return 'chat'
  if (pathname === '/apps' || pathname.startsWith('/apps/')) return 'apps'
  if (pathname === '/guides' || pathname.startsWith('/guides/')) return 'guides'
  return 'home'
}

function pathForTab(tab: TabId): string {
  switch (tab) {
    case 'home':
      return '/'
    case 'chat':
      return '/chat'
    case 'apps':
      return '/apps'
    case 'guides':
      return '/guides'
  }
}

type IconProps = { color?: unknown; size?: number; focused: boolean }

function HomeTabIcon({ color, size = 22, focused }: IconProps) {
  return (
    <Glyph
      name="home"
      size={size}
      color={typeof color === 'string' ? color : 'currentColor'}
      filled={focused}
    />
  )
}
function ChatTabIcon({ color, size = 22, focused }: IconProps) {
  return (
    <Glyph
      name="chat"
      size={size}
      color={typeof color === 'string' ? color : 'currentColor'}
      filled={focused}
    />
  )
}
function AppsTabIcon({ color, size = 22, focused }: IconProps) {
  return (
    <Glyph
      name="apps"
      size={size}
      color={typeof color === 'string' ? color : 'currentColor'}
      filled={focused}
    />
  )
}
function GuidesTabIcon({ color, size = 22, focused }: IconProps) {
  return (
    <Glyph
      name="guides"
      size={size}
      color={typeof color === 'string' ? color : 'currentColor'}
      filled={focused}
    />
  )
}

function SharedOverlays() {
  const {
    activeStoryId,
    newAppOpen,
    plansModalOpen,
    previewSheetOpen,
    setPreviewSheetOpen,
    toast,
  } = useWorkspace()
  return (
    <>
      {activeStoryId ? (
        <Suspense fallback={null}>
          <LazyStoryPlayer />
        </Suspense>
      ) : null}
      {newAppOpen ? (
        <Suspense fallback={null}>
          <LazyNewAppModal />
        </Suspense>
      ) : null}
      {plansModalOpen ? <PlansModal /> : null}

      {previewSheetOpen ? (
        <Sheet.Root open onOpenChange={setPreviewSheetOpen}>
          <Sheet.Backdrop className="ds-dialog-backdrop" />
          <Sheet.Popup
            aria-label="Live app preview"
            style={{
              position: 'fixed',
              left: 0,
              right: 0,
              bottom: 0,
              height: '86vh',
              borderTopLeftRadius: 26,
              borderTopRightRadius: 26,
              backgroundColor: 'var(--ds-bg)',
              borderTop: '1px solid var(--ds-border-strong)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              zIndex: 70,
            }}
          >
            <WorkspaceRightPanel onClose={() => setPreviewSheetOpen(false)} compact />
          </Sheet.Popup>
        </Sheet.Root>
      ) : null}

      {toast ? (
        <div className="ds-toast-viewport" role="status" aria-live="polite">
          <div className="ds-toast-item">
            {toast.tone === 'success' ? (
              <Glyph name="check" size={14} color="var(--ds-emerald)" />
            ) : toast.tone === 'error' ? (
              <Glyph name="alert" size={14} color="var(--ds-error)" />
            ) : null}
            <span>{toast.text}</span>
          </div>
        </div>
      ) : null}
    </>
  )
}

function NativeTabsBody() {
  const { chatActive, activeTab, selectApp } = useWorkspace()
  const { value: scheme } = useAppScheme()
  const isIos = platform === 'ios'
  const isAndroid = platform === 'android'

  return (
    <>
      <Tabs
        screenOptions={{
          headerShown: false,
          ...(isAndroid
            ? {
                tabBarActiveTintColor: scheme === 'dark' ? '#f4f4f6' : '#111113',
                tabBarInactiveTintColor: scheme === 'dark' ? '#71717a' : '#8a8a93',
                tabBarStyle: {
                  backgroundColor: scheme === 'dark' ? '#000000' : '#f7f7f8',
                },
              }
            : null),
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            tabBarIcon: isIos ? { type: 'sfSymbol', name: 'house' } : HomeTabIcon,
          }}
        />
        <Tabs.Screen
          name="chat"
          options={{
            title: 'Chat',
            tabBarIcon: isIos
              ? { type: 'sfSymbol', name: 'bubble.left.and.bubble.right' }
              : ChatTabIcon,
            tabBarBadge: chatActive && activeTab !== 'chat' ? '•' : undefined,
          }}
        />
        <Tabs.Screen
          name="apps"
          listeners={{
            tabPress() {
              if (activeTab === 'apps') selectApp(null, false)
            },
          }}
          options={{
            title: 'Apps',
            tabBarIcon: isIos ? { type: 'sfSymbol', name: 'square.grid.2x2' } : AppsTabIcon,
          }}
        />
        <Tabs.Screen
          name="guides"
          options={{
            title: 'Guides',
            tabBarIcon: isIos ? { type: 'sfSymbol', name: 'play.circle' } : GuidesTabIcon,
          }}
        />
      </Tabs>
      <SharedOverlays />
    </>
  )
}

function DesktopCommandBindings({ onToggleSplit }: { onToggleSplit: () => void }) {
  const { setActiveTab, setNewAppOpen } = useWorkspace()
  useCommand('app.new', () => setNewAppOpen(true))
  useCommand('view.split', onToggleSplit)
  useCommand('nav.home', () => setActiveTab('home'))
  useCommand('nav.chat', () => setActiveTab('chat'))
  useCommand('nav.apps', () => setActiveTab('apps'))
  useCommand('nav.guides', () => setActiveTab('guides'))
  return null
}

function DesktopSidebarBody() {
  const duo = useDuoState()
  const { activeTab, selectedAppSlug, selectApp, apps, connections, watchedGuides } = useWorkspace()
  const isWide = useWidthAtLeast(768)
  const useSidebar = platform === 'macos' || isWide

  const unreadGuidesCount = useMemo(
    () =>
      GUIDE_STORIES.filter(
        (g) => !watchedGuides.includes(g.id) && !g.isCompleted(apps, connections),
      ).length,
    [apps, connections, watchedGuides],
  )

  const selectedApp = useMemo(
    () => (selectedAppSlug ? (apps.find((a) => a.slug === selectedAppSlug) ?? null) : null),
    [apps, selectedAppSlug],
  )

  const showDetailBack = !duo.isSplit && activeTab === 'apps' && Boolean(selectedApp)
  const topTitle = duo.isSplit
    ? 'Disposabl'
    : showDetailBack && selectedApp
      ? selectedApp.name
      : activeTab === 'home'
        ? 'Disposabl'
        : activeTab === 'chat'
          ? 'Chat'
          : activeTab === 'apps'
            ? 'Apps'
            : 'Guides'

  if (useSidebar) {
    const fixedStage = duo.isSplit || activeTab === 'chat'
    return (
      <>
        <DesktopCommandBindings onToggleSplit={duo.toggleSplit} />
        <div className="ds-root">
          <DesktopRail
            duoActive={duo.isSplit}
            canToggleDuo={duo.canToggleSplit}
            onToggleDuo={duo.toggleSplit}
            unreadGuidesCount={unreadGuidesCount}
          />
          <div
            className="ds-main-column"
            style={
              fixedStage ? { height: '100vh', maxHeight: '100vh', overflow: 'hidden' } : undefined
            }
          >
            <DesktopTopBar
              title={topTitle}
              showBack={showDetailBack}
              onBack={() => selectApp(null, true)}
            />
            <DuoContainer
              layout={duo}
              fullHeight={fixedStage}
              primary={
                !duo.isSplit && activeTab === 'chat' ? (
                  <div
                    style={{
                      flex: 1,
                      height: '100%',
                      minHeight: 0,
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                    }}
                  >
                    <Slot />
                  </div>
                ) : (
                  <Slot />
                )
              }
              secondary={
                duo.isSplit ? (
                  <WorkspaceRightPanel
                    onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
                    compact={duo.posture === 'duo-tabletop'}
                  />
                ) : null
              }
            />
          </div>
        </div>
        <SharedOverlays />
      </>
    )
  }

  return (
    <>
      <div
        className="ds-root"
        style={{
          position: 'fixed',
          inset: 0,
          flexDirection: 'column',
          height: '100dvh',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        <TopChromeBar
          title={topTitle}
          duoActive={duo.isSplit}
          canToggleDuo={duo.canToggleSplit}
          onToggleDuo={duo.toggleSplit}
          showBack={showDetailBack}
          onBack={() => selectApp(null, true)}
          showRailControls
        />
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: activeTab === 'chat' ? 'hidden' : 'auto',
          }}
        >
          <Slot />
        </div>
        <WebFlushTabBar unreadGuidesCount={unreadGuidesCount} />
      </div>
      <SharedOverlays />
    </>
  )
}

function RoutedWorkspaceHost({
  mode,
  actions,
  onOpenSettings,
  onOpenLogin,
  onOpenPlans,
}: {
  mode: 'native-tabs' | 'sidebar'
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
}) {
  const duo = useDuoLayout()
  const pathname = usePathname()
  const router = useRouter()
  const routeTab = tabFromPath(pathname)

  const handleNavigateTab = useCallback(
    (tab: TabId) => {
      const target = pathForTab(tab)
      if (target !== pathname) {
        router.replace(target)
      }
    },
    [pathname, router],
  )

  return (
    <DuoStateContext.Provider value={duo}>
      <WorkspaceProvider
        actions={actions}
        onOpenSettings={onOpenSettings}
        onOpenLogin={onOpenLogin}
        onOpenPlans={onOpenPlans}
        isSplit={duo.isSplit}
        routeTab={routeTab}
        onNavigateTab={handleNavigateTab}
      >
        {mode === 'native-tabs' ? <NativeTabsBody /> : <DesktopSidebarBody />}
      </WorkspaceProvider>
    </DuoStateContext.Provider>
  )
}

export function NativeTabsLayoutShell(props: {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  signedIn?: boolean
  scheme?: string
}) {
  return (
    <DuoRootProvider>
      <RoutedWorkspaceHost
        mode={platform === 'macos' ? 'sidebar' : 'native-tabs'}
        actions={props.actions}
        onOpenSettings={props.onOpenSettings}
        onOpenLogin={props.onOpenLogin}
        onOpenPlans={props.onOpenPlans}
      />
    </DuoRootProvider>
  )
}

export function DesktopSidebarLayoutShell(props: {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  signedIn?: boolean
  scheme?: string
}) {
  return (
    <DuoRootProvider>
      <RoutedWorkspaceHost
        mode="sidebar"
        actions={props.actions}
        onOpenSettings={props.onOpenSettings}
        onOpenLogin={props.onOpenLogin}
        onOpenPlans={props.onOpenPlans}
      />
    </DuoRootProvider>
  )
}

/**
 * Shared screen wrapper for each of the 4 tab routes (index, chat, apps, guides).
 * - On iOS & Android (inside One's native <Tabs>): renders TopChromeBar + scrollable/flex body
 *   (and DuoContainer split when unfolded on iPhone Duo Book!).
 * - On macOS & Web (inside DesktopSidebarBody): renders the screen directly inside the sidebar shell.
 */
export function TabPage({ tab, children }: { tab: TabId; children: ReactNode }) {
  const duo = useDuoState()
  const { selectedAppSlug, selectApp, apps } = useWorkspace()
  const isNativeTabs = platform === 'ios' || platform === 'android'

  const screenNode =
    tab === 'chat' ? (
      <div
        style={{
          flex: 1,
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {children}
      </div>
    ) : (
      children
    )

  if (!isNativeTabs) {
    return screenNode
  }

  const selectedApp = selectedAppSlug
    ? (apps.find((a) => a.slug === selectedAppSlug) ?? null)
    : null
  const showDetailBack = !duo.isSplit && tab === 'apps' && Boolean(selectedApp)
  const title = duo.isSplit
    ? 'Disposabl'
    : showDetailBack && selectedApp
      ? selectedApp.name
      : tab === 'home'
        ? 'Disposabl'
        : tab === 'chat'
          ? 'Chat'
          : tab === 'apps'
            ? 'Apps'
            : 'Guides'

  const primaryPane = (
    <div
      style={{
        flex: 1,
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--ds-bg)',
        overflow: 'hidden',
      }}
    >
      <TopChromeBar
        title={title}
        duoActive={duo.isSplit}
        canToggleDuo={duo.canToggleSplit}
        onToggleDuo={duo.toggleSplit}
        showBack={showDetailBack}
        onBack={() => selectApp(null, true)}
        showRailControls
      />
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {tab === 'chat' ? (
          screenNode
        ) : (
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
            {screenNode}
          </Scroll>
        )}
      </div>
    </div>
  )

  if (duo.isSplit) {
    return (
      <DuoContainer
        layout={duo}
        fullHeight
        primary={primaryPane}
        secondary={
          <WorkspaceRightPanel
            onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
            compact={duo.posture === 'duo-tabletop'}
          />
        }
      />
    )
  }

  return primaryPane
}
