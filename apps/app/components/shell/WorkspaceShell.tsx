import { cn } from '@disposabl/kit/client/ui/utils'
import {
  loadWithRetry,
  platform,
  Slot,
  Tabs,
  useCommand,
  usePathname,
  useRouter,
  useSafeAreaInsets,
  useSystemScheme,
} from 'one'
import { SafeArea, Scroll, Sheet } from 'one/ui'
import {
  Component,
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react'
import { uploadPendingAttachments } from '../../lib/attachments'
import type { AppItem, TabId } from '../../lib/types'
import { extractAppIdFromPath, readInitialRoute, saveDraftPrompt } from '../../lib/urlSync'
import { useAndroidBack } from '../../lib/useAndroidBack'
import { useMobileVisualViewport } from '../../lib/useMobileVisualViewport'
import { useAppScheme } from '../../lib/useScheme'
import { hasStoredConvexSession, useCanUseLiveConvex } from '../../lib/workspaceData'
import { DisposablLoader } from '../design/Brand'
import { Glyph, type GlyphName } from '../design/Icons'
import { DuoContainer } from '../duo/DuoContainer'
import { DuoRootProvider } from '../duo/DuoRootProvider'
import { useDuoLayout, useWidthAtLeast, type DuoLayoutState } from '../duo/useDuoLayout'
import { LandingPage } from '../home/LandingPage'
import { PublicPageShell } from '../home/PublicPageShell'
import { getAndroidTabBarColors } from './androidTabBar'
import {
  AppSectionBar,
  DesktopRail,
  DesktopTopBar,
  TopChromeBar,
  WebFlushTabBar,
} from './NavChrome'
import {
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
  useWorkspaceToast,
  useWorkspaceUI,
  WorkspaceProvider,
} from './WorkspaceContext'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function recoverableLazy<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  const make = () =>
    lazy(
      () =>
        loadWithRetry(load).catch((err) => {
          Comp = make()
          throw err
        }) as Promise<{ default: T }>,
    )
  let Comp = make()
  return function LazyView(props: ComponentProps<T>) {
    const Current = Comp
    return <Current {...props} />
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lazyNamed = <M extends Record<string, any>, K extends keyof M>(
  load: () => Promise<M>,
  key: K,
) => recoverableLazy(() => load().then((m) => ({ default: m[key] })))

const LazyStory = lazyNamed(() => import('../guides/StoryPlayer'), 'StoryPlayer')
const LazyNearby = lazyNamed(() => import('../apps/NearbyInstallModal'), 'NearbyInstallModal')
const LazyIosInstall = lazyNamed(() => import('../apps/InstallModals'), 'IosInstallModal')
const LazyAndroidInstall = lazyNamed(() => import('../apps/InstallModals'), 'AndroidInstallModal')
const LazyNewApp = lazyNamed(() => import('../apps/NewAppSheet'), 'NewAppSheet')
const LazyShare = lazyNamed(() => import('../apps/ShareAppModal'), 'ShareAppModal')
const LazySharedApp = lazyNamed(() => import('../apps/SharedAppView'), 'SharedAppPage')
const LazyDomains = lazyNamed(() => import('../domains/DomainsModal'), 'DomainsModal')
const LazyConnections = lazyNamed(
  () => import('../settings/AccountConnectionsModal'),
  'AccountConnectionsModal',
)
const LazySettings = lazyNamed(() => import('../settings/SettingsView'), 'SettingsView')
const LazyRightPanel = lazyNamed(() => import('../duo/WorkspaceRightPanel'), 'WorkspaceRightPanel')
const LazyPlans = lazyNamed(() => import('./PlansModal'), 'PlansModal')

class LazySlot extends Component<
  { fallback?: ReactNode; onErrorDismiss?: () => void; children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onErrorDismiss?.()
  }
  render() {
    if (this.state.failed) {
      if (this.props.onErrorDismiss) return null
      return (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-ds-ink-secondary"
        >
          <span>Could not load view.</span>
          <button
            type="button"
            className="min-h-11 cursor-pointer rounded-lg border border-ds-border-strong bg-ds-surface px-4 text-sm font-medium text-ds-ink"
            onClick={() => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }))}
          >
            Retry
          </button>
        </div>
      )
    }
    return (
      <Suspense key={this.state.attempt} fallback={this.props.fallback ?? null}>
        {this.props.children}
      </Suspense>
    )
  }
}

const PaneLoader = ({ label }: { label: string }) => (
  <div className="flex flex-1 items-center justify-center p-6">
    <DisposablLoader label={label} />
  </div>
)
const FlexScroll = ({ children }: { children: ReactNode }) => (
  <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
    {children}
  </Scroll>
)

const DuoStateContext = createContext<DuoLayoutState | null>(null)
export function useDuoState(): DuoLayoutState {
  const ctx = useContext(DuoStateContext)
  if (!ctx) throw new Error('useDuoState must be used inside WorkspaceShell')
  return ctx
}

const tabFromPath = (p: string): TabId =>
  p === '/apps' || p.startsWith('/apps/')
    ? 'apps'
    : p === '/guides' || p.startsWith('/guides/')
      ? 'guides'
      : 'chat'
const findSelectedApp = (apps: readonly AppItem[], key: string | null) =>
  key
    ? (apps.find((a) => a._id === key || a.slug.toLowerCase() === key.toLowerCase()) ?? null)
    : null
const tabLabel = (tab: TabId, chatFallback: string) =>
  tab === 'chat' ? chatFallback : tab === 'apps' ? 'Apps' : 'Guides'
const makeTabIcon =
  (name: GlyphName) =>
  ({ color, size = 22, focused }: { color?: unknown; size?: number; focused: boolean }) => (
    <Glyph
      name={name}
      size={size}
      color={typeof color === 'string' ? color : 'currentColor'}
      filled={focused}
    />
  )
const ChatTabIcon = makeTabIcon('chat')
const AppsTabIcon = makeTabIcon('apps')
const GuidesTabIcon = makeTabIcon('guides')

function ToastViewport() {
  const { toast } = useWorkspaceToast()
  if (!toast) return null
  return (
    <div
      className="pointer-events-none fixed inset-x-4 top-[calc(16px+env(safe-area-inset-top,0px))] z-[90] flex flex-col items-center gap-2"
      role="status"
      aria-live="polite"
    >
      <div className="pointer-events-auto inline-flex items-center gap-2 rounded-[10px] bg-ds-inverse px-4 py-2 text-[13px] font-medium text-ds-inverse-ink shadow-ds-md">
        {toast.tone === 'success' && <Glyph name="check" size={14} color="var(--ds-emerald)" />}
        {toast.tone === 'error' && <Glyph name="alert" size={14} color="var(--ds-error)" />}
        <span>{toast.text}</span>
      </div>
    </div>
  )
}

function ShareAppModalHost(p: { app: AppItem; onClose: () => void; onErrorDismiss: () => void }) {
  const { apps } = useWorkspaceApps()
  return (
    <LazySlot onErrorDismiss={p.onErrorDismiss}>
      <LazyShare
        open
        onOpenChange={(o) => !o && p.onClose()}
        app={apps.find((a) => a._id === p.app._id) ?? p.app}
      />
    </LazySlot>
  )
}

function SharedOverlays() {
  const ui = useWorkspaceUI()
  const { apps, sandboxCanvas } = useWorkspaceApps()
  const act = useWorkspaceActions()

  useEffect(() => {
    if (ui.previewSheetOpen && !sandboxCanvas.running && apps.length === 0) {
      act.setPreviewSheetOpen(false)
    }
  }, [act, apps.length, sandboxCanvas.running, ui.previewSheetOpen])
  const fail = (close: () => void) => () => {
    close()
    act.showToast('Could not load view. Please try again.', 'error')
  }
  const slot = (close: () => void, node: ReactNode) => (
    <LazySlot onErrorDismiss={fail(close)}>{node}</LazySlot>
  )
  const modalProps = (close: () => void) => ({
    open: true as const,
    onOpenChange: (o: boolean) => !o && close(),
  })

  const openNearbyFromInstall = () => {
    if (!ui.installSheet) return
    const { app, platform: plat, downloadUrl, branchLabel, siblings } = ui.installSheet
    const pool = siblings ?? app.deployments
    const urlFor = (p: 'ios' | 'android') =>
      (plat === p ? downloadUrl : undefined) ?? pool.find((d) => d.platform === p)?.url
    act.openNearbySheet({
      app,
      platform: plat,
      branchLabel,
      iosUrl: urlFor('ios'),
      androidUrl: urlFor('android'),
    })
  }

  const InstallModal = ui.installSheet?.platform === 'ios' ? LazyIosInstall : LazyAndroidInstall

  const closeInstall = () => act.patchOverlays({ installSheet: null })
  const closeNearby = () => act.patchOverlays({ nearbySheet: null })
  const closeDomains = () => act.patchOverlays({ domainsSheet: null })
  const closeShare = () => act.patchOverlays({ shareSheet: null })
  const closeConnections = () =>
    act.patchOverlays({ connectionsModal: { ...ui.connectionsModal, open: false } })

  return (
    <>
      {ui.activeStoryId && slot(() => act.openStory(null), <LazyStory />)}
      {ui.newAppSheetOpen && slot(() => act.setNewAppSheetOpen(false), <LazyNewApp />)}
      {ui.plansModalOpen && slot(() => act.setPlansModalOpen(false), <LazyPlans />)}
      {ui.installSheet &&
        slot(
          closeInstall,
          <InstallModal
            {...modalProps(closeInstall)}
            app={ui.installSheet.app}
            downloadUrl={ui.installSheet.downloadUrl}
            previewMode={ui.installSheet.preview}
            onOpenNearby={platform === 'macos' ? openNearbyFromInstall : undefined}
          />,
        )}
      {platform === 'macos' &&
        ui.nearbySheet &&
        slot(
          closeNearby,
          <LazyNearby
            {...modalProps(closeNearby)}
            app={ui.nearbySheet.app}
            branchLabel={ui.nearbySheet.branchLabel}
            iosUrl={ui.nearbySheet.iosUrl}
            androidUrl={ui.nearbySheet.androidUrl}
            initialPlatform={ui.nearbySheet.platform}
          />,
        )}
      {ui.domainsSheet &&
        slot(closeDomains, <LazyDomains {...modalProps(closeDomains)} app={ui.domainsSheet.app} />)}
      {ui.shareSheet && (
        <ShareAppModalHost
          app={ui.shareSheet.app}
          onClose={closeShare}
          onErrorDismiss={fail(closeShare)}
        />
      )}
      {ui.connectionsModal.open &&
        slot(
          closeConnections,
          <LazyConnections
            {...modalProps(closeConnections)}
            initialSection={ui.connectionsModal.section}
          />,
        )}
      {ui.previewSheetOpen && (
        <Sheet.Root open onOpenChange={act.setPreviewSheetOpen} snapPoints={[0.94]}>
          <Sheet.Viewport>
            <Sheet.Backdrop className="fixed inset-0 z-0 bg-[light-dark(rgba(0,0,0,0.32),rgba(0,0,0,0.72))]" />
            <Sheet.Popup
              aria-label={sandboxCanvas.running ? 'Disposabl Canvas preview' : 'Live app preview'}
              className="relative z-[1] mx-auto flex h-full w-full max-w-[min(760px,100vw)] flex-1 flex-col overflow-hidden rounded-t-[22px] bg-ds-bg font-sans text-ds-ink shadow-ds-lg outline-none box-border"
            >
              <SafeArea.View
                edges={['left', 'right', 'bottom']}
                className="flex h-full min-h-0 flex-1 flex-col box-border"
              >
                <LazySlot fallback={<PaneLoader label="Loading preview" />}>
                  <LazyRightPanel onClose={() => act.setPreviewSheetOpen(false)} compact />
                </LazySlot>
              </SafeArea.View>
            </Sheet.Popup>
          </Sheet.Viewport>
        </Sheet.Root>
      )}
      <ToastViewport />
    </>
  )
}

function useAutoOpenSandboxSplit(
  duo: DuoLayoutState,
  {
    enabled,
    sandboxRunning,
    hasApps,
  }: { enabled: boolean; sandboxRunning: boolean; hasApps: boolean },
) {
  const autoOpenedSplitRef = useRef(false)
  const { isSplit, isPhysicalDuo, canToggleSplit, openSplit, closeSplit } = duo

  useEffect(() => {
    if (!sandboxRunning) {
      if (autoOpenedSplitRef.current && isSplit && !isPhysicalDuo && !hasApps) {
        closeSplit()
      }
      autoOpenedSplitRef.current = false
      return
    }
    if (!enabled || !canToggleSplit) return
    if (!autoOpenedSplitRef.current) {
      autoOpenedSplitRef.current = true
      if (!isSplit) openSplit()
    }
  }, [
    canToggleSplit,
    closeSplit,
    enabled,
    hasApps,
    isPhysicalDuo,
    isSplit,
    openSplit,
    sandboxRunning,
  ])
}

function NativeTabsBody({ onKeepDemoChat }: { onKeepDemoChat?: () => void }) {
  const duo = useDuoState()
  const { activeTab } = useWorkspaceUI()
  const { apps, sandboxCanvas } = useWorkspaceApps()
  const { selectApp } = useWorkspaceActions()
  const { value: scheme } = useAppScheme()
  const systemScheme = useSystemScheme()
  const isIos = platform === 'ios'
  const androidColors = platform === 'android' ? getAndroidTabBarColors(scheme, systemScheme) : null

  useAutoOpenSandboxSplit(duo, {
    enabled: true,
    sandboxRunning: sandboxCanvas.running,
    hasApps: apps.length > 0,
  })

  return (
    <>
      <Tabs
        screenOptions={{
          headerShown: false,
          ...(isIos && { tabBarActiveTintColor: scheme === 'dark' ? '#f8f5ef' : '#101a32' }),
          ...(androidColors && {
            tabBarActiveTintColor: androidColors.activeTint,
            tabBarInactiveTintColor: androidColors.inactiveTint,
            tabBarActiveIndicatorColor: androidColors.activeIndicator,
            tabBarStyle: { backgroundColor: androidColors.background },
          }),
        }}
      >
        <Tabs.Screen
          name="index"
          listeners={onKeepDemoChat ? { tabPress: onKeepDemoChat } : undefined}
          options={{
            title: 'Chat',
            tabBarIcon: isIos
              ? { type: 'sfSymbol', name: 'bubble.left.and.bubble.right' }
              : ChatTabIcon,
          }}
        />
        <Tabs.Screen
          name="apps"
          listeners={{ tabPress: () => activeTab === 'apps' && selectApp(null, false) }}
          options={{
            title: 'Apps',
            tabBarIcon: isIos ? { type: 'sfSymbol', name: 'square.grid.2x2' } : AppsTabIcon,
          }}
        />
        <Tabs.Screen
          name="guides"
          options={{
            title: 'Guides',
            inactive: 'unmount',
            tabBarIcon: isIos ? { type: 'sfSymbol', name: 'play.circle' } : GuidesTabIcon,
          }}
        />
      </Tabs>
      <SharedOverlays />
    </>
  )
}

function DesktopCommandBindings({ onToggleSplit }: { onToggleSplit: () => void }) {
  const { setActiveTab, startNewApp, focusAppsSearch, setSettingsPageOpen } = useWorkspaceActions()
  const { onOpenSettings } = useWorkspaceUI()
  useCommand('app.new', startNewApp)
  useCommand('view.split', onToggleSplit)
  useCommand('nav.chat', () => setActiveTab('chat'))
  useCommand('nav.apps', () => setActiveTab('apps'))
  useCommand('nav.guides', () => setActiveTab('guides'))
  useCommand('apps.search', focusAppsSearch)
  useCommand('nav.settings', () => (onOpenSettings ? onOpenSettings() : setSettingsPageOpen(true)))
  return null
}

const RightPreviewSlot = ({
  duo,
  safeTop,
  ipadTopClear,
}: {
  duo: DuoLayoutState
  safeTop?: boolean
  ipadTopClear?: boolean
}) => (
  <LazySlot fallback={<PaneLoader label="Loading preview" />}>
    <LazyRightPanel
      onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
      compact={duo.posture === 'duo-tabletop'}
      safeTop={safeTop}
      ipadTopClear={ipadTopClear}
    />
  </LazySlot>
)

function MobileHeaderChrome(p: {
  title: string
  duo: DuoLayoutState
  showDetailBack: boolean
  showSettingsBack?: boolean
  onSettingsBack?: () => void
  selectedApp: AppItem | null
  openAppsOnBack: boolean
  noSafeTop?: boolean
  topPad?: number
}) {
  const { appSection } = useWorkspaceApps()
  const { selectApp, openAppSection } = useWorkspaceActions()
  const showBack = p.showDetailBack || Boolean(p.showSettingsBack)
  return (
    <>
      <TopChromeBar
        title={p.title}
        appContext={p.showDetailBack ? p.selectedApp : null}
        duoActive={p.duo.isSplit}
        canToggleDuo={p.duo.canToggleSplit}
        onToggleDuo={p.duo.toggleSplit}
        showBack={showBack}
        backLabel={p.showSettingsBack ? 'Back' : undefined}
        onBack={
          p.showSettingsBack && p.onSettingsBack
            ? p.onSettingsBack
            : () => selectApp(null, p.openAppsOnBack)
        }
        noSafeTop={p.noSafeTop}
        topPad={p.topPad}
        showRailControls
      />
      {p.showDetailBack && p.selectedApp && (
        <AppSectionBar
          app={p.selectedApp}
          value={appSection}
          onChange={(next) => openAppSection(p.selectedApp!, next)}
        />
      )}
    </>
  )
}

const subscribeStorage = (cb: () => void) => {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener('storage', cb)
  return () => window.removeEventListener('storage', cb)
}

function DesktopSidebarBody() {
  const liveConvex = useCanUseLiveConvex()
  const duo = useDuoState()
  const router = useRouter()
  const pathname = usePathname()
  const { activeTab, demoWorkspaceOpen, webLandingOpen, onOpenLogin, settingsPageOpen } =
    useWorkspaceUI()
  const { selectedAppSlug, apps, isDemo, sandboxCanvas } = useWorkspaceApps()
  const { isAuthenticated, authLoading } = useWorkspaceBilling()
  const {
    selectApp,
    setWebLandingOpen,
    setActiveTab,
    setSettingsPageOpen,
    sendChatMessage,
    generateUploadUrl,
    setChatDraft,
  } = useWorkspaceActions()
  const hasStoredSession = useSyncExternalStore(
    subscribeStorage,
    hasStoredConvexSession,
    () => false,
  )
  const isWide = useWidthAtLeast(768)
  const useSidebar = platform === 'macos' || isWide
  const selectedApp = useMemo(() => findSelectedApp(apps, selectedAppSlug), [apps, selectedAppSlug])
  const routeAppId = platform === 'web' ? extractAppIdFromPath(pathname) : null
  const waitingForAuth =
    platform === 'web' &&
    !isAuthenticated &&
    !demoWorkspaceOpen &&
    !webLandingOpen &&
    authLoading &&
    hasStoredSession
  const showingLanding =
    platform === 'web' &&
    !waitingForAuth &&
    ((!isAuthenticated && !demoWorkspaceOpen) || webLandingOpen)
  const isSettingsActive = settingsPageOpen || pathname === '/settings'
  const showingSharedApp =
    platform === 'web' && !isAuthenticated && !demoWorkspaceOpen && !webLandingOpen && routeAppId
  const mobileViewport = useMobileVisualViewport(
    platform === 'web' && !useSidebar && !showingLanding && !waitingForAuth && !showingSharedApp,
  )

  useAutoOpenSandboxSplit(duo, {
    enabled: !showingLanding && !waitingForAuth && !isSettingsActive && useSidebar,
    sandboxRunning: sandboxCanvas.running,
    hasApps: apps.length > 0,
  })

  if (showingSharedApp) {
    const fallback = (
      <PublicPageShell activePage="showcase">
        <div className="flex min-h-[360px] w-full flex-1 flex-col items-center justify-center gap-3 px-5 py-12 text-center">
          <DisposablLoader label="Loading app" />
        </div>
      </PublicPageShell>
    )
    return (
      <>
        {authLoading ? (
          fallback
        ) : (
          <LazySlot fallback={fallback}>
            <LazySharedApp appId={routeAppId} />
          </LazySlot>
        )}
        <SharedOverlays />
      </>
    )
  }

  if (waitingForAuth) {
    return (
      <>
        <div
          className="flex min-h-dvh w-full flex-1 items-center justify-center bg-ds-bg p-6 font-sans text-ds-ink box-border"
          role="status"
          aria-label="Loading workspace"
        >
          <DisposablLoader label="Loading workspace" />
        </div>
        <SharedOverlays />
      </>
    )
  }

  if (showingLanding) {
    const goLogin = () => (onOpenLogin ? onOpenLogin() : router.push('/login'))
    return (
      <>
        <LandingPage
          canSignIn={liveConvex}
          isSignedIn={isAuthenticated}
          onBackToStudio={isAuthenticated ? () => setWebLandingOpen(false) : undefined}
          onSignIn={goLogin}
          onSubmitPrompt={(prompt, files = []) => {
            if (!isAuthenticated) {
              saveDraftPrompt(prompt)
              setChatDraft(prompt)
              goLogin()
              return
            }
            setWebLandingOpen(false)
            setActiveTab('chat')
            void (async () => {
              const uploaded = files.length
                ? await uploadPendingAttachments(files, generateUploadUrl)
                : []
              await sendChatMessage(prompt, uploaded)
            })()
          }}
        />
        <SharedOverlays />
      </>
    )
  }

  const showDetailBack =
    !duo.isSplit &&
    !isSettingsActive &&
    activeTab === 'apps' &&
    Boolean(selectedApp || (!isDemo && selectedAppSlug))
  const topTitle = isSettingsActive
    ? 'Settings'
    : duo.isSplit
      ? 'Disposabl'
      : showDetailBack
        ? 'Apps'
        : tabLabel(activeTab, 'Disposabl')

  if (useSidebar) {
    const fixedStage = !isSettingsActive && (duo.isSplit || activeTab === 'chat')
    return (
      <>
        <DesktopCommandBindings onToggleSplit={duo.toggleSplit} />
        <div className="ds-desktop-surface relative flex min-h-dvh w-full flex-1 flex-row bg-ds-bg font-sans text-ds-ink box-border">
          <DesktopRail
            duoActive={duo.isSplit}
            canToggleDuo={duo.canToggleSplit}
            onToggleDuo={duo.toggleSplit}
          />
          <div
            className={cn(
              'relative flex min-h-0 min-w-0 flex-1 flex-col',
              platform === 'macos' && 'pt-[env(safe-area-inset-top,0px)]',
              fixedStage && 'h-dvh max-h-dvh overflow-hidden',
            )}
          >
            {!duo.isSplit && !showDetailBack && <DesktopTopBar title={topTitle} />}
            {settingsPageOpen ? (
              <FlexScroll>
                <LazySlot fallback={<PaneLoader label="Loading settings" />}>
                  <LazySettings embeddedPage />
                </LazySlot>
              </FlexScroll>
            ) : (
              <DuoContainer
                layout={duo}
                fullHeight={fixedStage}
                primary={
                  duo.isSplit ? (
                    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                      <DesktopTopBar
                        title={showDetailBack ? 'Apps' : tabLabel(activeTab, 'Chat')}
                        showBack={showDetailBack}
                        onBack={() => selectApp(null, true)}
                        splitPaneHeader
                      />
                      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        {activeTab === 'chat' ? (
                          <Slot />
                        ) : (
                          <FlexScroll>
                            <Slot />
                          </FlexScroll>
                        )}
                      </div>
                    </div>
                  ) : activeTab === 'chat' ? (
                    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                      <Slot />
                    </div>
                  ) : (
                    <Slot />
                  )
                }
                secondary={duo.isSplit ? <RightPreviewSlot duo={duo} /> : null}
              />
            )}
          </div>
        </div>
        <SharedOverlays />
      </>
    )
  }

  return (
    <>
      <div
        className="fixed inset-0 flex h-dvh min-h-0 w-full flex-1 flex-col overflow-hidden bg-ds-bg font-sans text-ds-ink box-border"
        style={mobileViewport.viewportStyle}
      >
        <MobileHeaderChrome
          title={topTitle}
          duo={duo}
          showDetailBack={showDetailBack}
          showSettingsBack={isSettingsActive && !showDetailBack}
          onSettingsBack={() => {
            if (settingsPageOpen) setSettingsPageOpen(false)
            else setActiveTab('chat')
          }}
          selectedApp={selectedApp}
          openAppsOnBack
        />
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            !isSettingsActive && activeTab === 'chat' ? 'overflow-hidden' : 'overflow-auto',
          )}
        >
          {settingsPageOpen && pathname !== '/settings' ? (
            <LazySlot fallback={<PaneLoader label="Loading settings" />}>
              <LazySettings embeddedPage />
            </LazySlot>
          ) : (
            <Slot />
          )}
        </div>
        {!mobileViewport.keyboardOpen && <WebFlushTabBar />}
      </div>
      <SharedOverlays />
    </>
  )
}

type LayoutShellProps = {
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  onKeepDemoChat?: () => void
  signedIn?: boolean
  demoMode?: boolean
  settingsRequested?: boolean
  userLabel?: string
  scheme?: string
}

function RoutedWorkspaceHost({
  mode,
  scheme: _scheme,
  onKeepDemoChat,
  ...props
}: LayoutShellProps & { mode: 'native-tabs' | 'sidebar' }) {
  const duo = useDuoLayout()
  const pathname = usePathname()
  const router = useRouter()
  const handleNavigateTab = useCallback(
    (tab: TabId) => {
      const keepDemo = Boolean(props.demoMode) || readInitialRoute().demoRequested
      if (
        tab === 'apps' &&
        !props.settingsRequested &&
        (pathname === '/apps' || pathname.startsWith('/apps/'))
      )
        return
      if (tab === 'chat') {
        if (keepDemo) onKeepDemoChat?.()
        if (pathname !== '/' || props.settingsRequested) {
          router.replace(keepDemo ? { pathname: '/', params: { demo: '1' } } : '/')
        }
        return
      }
      const target = `/${tab}` as '/apps' | '/guides'
      if (target !== pathname || props.settingsRequested) {
        router.replace(keepDemo ? { pathname: target, params: { demo: '1' } } : target)
      }
    },
    [onKeepDemoChat, pathname, props.demoMode, props.settingsRequested, router],
  )
  return (
    <DuoStateContext.Provider value={duo}>
      <WorkspaceProvider
        {...props}
        isSplit={duo.isSplit}
        routeTab={tabFromPath(pathname)}
        onNavigateTab={handleNavigateTab}
      >
        {mode === 'native-tabs' ? (
          <NativeTabsBody onKeepDemoChat={onKeepDemoChat} />
        ) : (
          <DesktopSidebarBody />
        )}
      </WorkspaceProvider>
    </DuoStateContext.Provider>
  )
}

export const NativeTabsLayoutShell = (props: LayoutShellProps) => (
  <DuoRootProvider>
    <RoutedWorkspaceHost {...props} mode={platform === 'macos' ? 'sidebar' : 'native-tabs'} />
  </DuoRootProvider>
)

export const DesktopSidebarLayoutShell = (props: LayoutShellProps) => (
  <DuoRootProvider>
    <RoutedWorkspaceHost {...props} mode="sidebar" />
  </DuoRootProvider>
)

export function TabPage({ tab, children }: { tab: TabId; children: ReactNode }) {
  const duo = useDuoState()
  const { activeTab } = useWorkspaceUI()
  const { isDemo, selectedAppSlug, apps } = useWorkspaceApps()
  const { selectApp } = useWorkspaceActions()
  const isNativeTabs = platform === 'ios' || platform === 'android'
  const selectedApp = isNativeTabs ? findSelectedApp(apps, selectedAppSlug) : null
  const showDetailBack =
    isNativeTabs &&
    !duo.isSplit &&
    tab === 'apps' &&
    Boolean(selectedApp || (!isDemo && selectedAppSlug))
  useAndroidBack(showDetailBack && activeTab === 'apps', () => selectApp(null, false))

  const screenNode =
    tab === 'chat' ? (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
    ) : (
      children
    )
  if (!isNativeTabs) return screenNode

  const insets = typeof useSafeAreaInsets === 'function' ? useSafeAreaInsets() : { top: 0 }
  const ipadTopClear = platform === 'ios' && duo.isSplit && !duo.isPhysicalDuo
  const ipadTopPad = ipadTopClear ? insets.top + 60 : undefined

  const title = duo.isSplit ? 'Disposabl' : showDetailBack ? 'Apps' : tabLabel(tab, 'Chat')
  const primaryPane = (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-ds-bg">
      <MobileHeaderChrome
        title={title}
        duo={duo}
        showDetailBack={showDetailBack}
        selectedApp={selectedApp}
        openAppsOnBack={false}
        noSafeTop={duo.posture === 'duo-tabletop'}
        topPad={ipadTopPad}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {tab === 'chat' ? screenNode : <FlexScroll>{screenNode}</FlexScroll>}
      </div>
    </div>
  )

  return duo.isSplit ? (
    <DuoContainer
      layout={duo}
      fullHeight
      primary={primaryPane}
      secondary={
        <RightPreviewSlot
          duo={duo}
          safeTop={duo.posture !== 'duo-book' || platform === 'android'}
          ipadTopClear={ipadTopClear}
        />
      }
    />
  ) : (
    primaryPane
  )
}
