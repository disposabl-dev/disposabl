import '../theme.css'
import {
  loadWithRetry,
  platform,
  Slot,
  Tabs,
  useCommand,
  usePathname,
  useRouter,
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
  useMemo,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from 'react'
import type { AppItem, TabId } from '../../lib/types'
import { uploadPendingAttachments } from '../../lib/attachments'
import { extractAppIdFromPath } from '../../lib/urlSync'
import { useAndroidBack } from '../../lib/useAndroidBack'
import { useAppScheme } from '../../lib/useScheme'
import { canUseLiveConvex } from '../../lib/workspaceData'
import { DisposablLoader } from '../design/Brand'
import { PublicPageShell } from '../home/PublicPageShell'
import { Glyph } from '../design/Icons'
import { DuoContainer } from '../duo/DuoContainer'
import { DuoRootProvider } from '../duo/DuoRootProvider'
import { useDuoLayout, useWidthAtLeast, type DuoLayoutState } from '../duo/useDuoLayout'
import { GUIDE_STORIES } from '../guides/catalog'
import { LandingPage } from '../home/LandingPage'
import { getAndroidTabBarColors } from './androidTabBar'
import {
  AppSectionBar,
  DesktopRail,
  DesktopTopBar,
  TopChromeBar,
  WebFlushTabBar,
} from './NavChrome'
import {
  WorkspaceProvider,
  useWorkspaceActions,
  useWorkspaceApps,
  useWorkspaceBilling,
  useWorkspaceToast,
  useWorkspaceUI,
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

const LazyStoryPlayer = recoverableLazy(() =>
  import('../guides/StoryPlayer').then((m) => ({ default: m.StoryPlayer })),
)
const LazyNearbyInstallModal = recoverableLazy(() =>
  import('../apps/NearbyInstallModal').then((m) => ({ default: m.NearbyInstallModal })),
)
const LazyIosInstallModal = recoverableLazy(() =>
  import('../apps/InstallModals').then((m) => ({ default: m.IosInstallModal })),
)
const LazyAndroidInstallModal = recoverableLazy(() =>
  import('../apps/InstallModals').then((m) => ({ default: m.AndroidInstallModal })),
)
const LazyNewAppSheet = recoverableLazy(() =>
  import('../apps/NewAppSheet').then((m) => ({ default: m.NewAppSheet })),
)
const LazyShareAppModal = recoverableLazy(() =>
  import('../apps/ShareAppModal').then((m) => ({ default: m.ShareAppModal })),
)
const LazySharedAppPage = recoverableLazy(() =>
  import('../apps/SharedAppView').then((m) => ({ default: m.SharedAppPage })),
)
const LazyDomainsModal = recoverableLazy(() =>
  import('../domains/DomainsModal').then((m) => ({ default: m.DomainsModal })),
)
const LazyAccountConnectionsModal = recoverableLazy(() =>
  import('../settings/AccountConnectionsModal').then((m) => ({
    default: m.AccountConnectionsModal,
  })),
)
const LazyAppSettingsModal = recoverableLazy(() =>
  import('../settings/AppSettingsModal').then((m) => ({ default: m.AppSettingsModal })),
)
const LazySettingsView = recoverableLazy(() =>
  import('../settings/SettingsView').then((m) => ({ default: m.SettingsView })),
)
const LazyWorkspaceRightPanel = recoverableLazy(() =>
  import('../duo/WorkspaceRightPanel').then((m) => ({ default: m.WorkspaceRightPanel })),
)
const LazyPlansModal = recoverableLazy(() =>
  import('./PlansModal').then((m) => ({ default: m.PlansModal })),
)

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
            className="min-h-11 rounded-lg border border-ds-border-strong bg-ds-surface px-4 text-sm font-medium text-ds-ink cursor-pointer"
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

const DuoStateContext = createContext<DuoLayoutState | null>(null)

export function useDuoState(): DuoLayoutState {
  const ctx = useContext(DuoStateContext)
  if (!ctx) throw new Error('useDuoState must be used inside WorkspaceShell')
  return ctx
}

function tabFromPath(pathname: string): TabId {
  if (pathname === '/apps' || pathname.startsWith('/apps/')) return 'apps'
  if (pathname === '/guides' || pathname.startsWith('/guides/')) return 'guides'
  return 'chat'
}

function pathForTab(tab: TabId): string {
  switch (tab) {
    case 'chat':
      return '/'
    case 'apps':
      return '/apps'
    case 'guides':
      return '/guides'
  }
}

type IconProps = { color?: unknown; size?: number; focused: boolean }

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

function ToastViewport() {
  const { toast } = useWorkspaceToast()
  if (!toast) return null
  return (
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
  )
}

function ShareAppModalHost({
  app,
  onClose,
  onErrorDismiss,
}: {
  app: AppItem
  onClose: () => void
  onErrorDismiss: () => void
}) {
  const { apps } = useWorkspaceApps()
  const liveShareApp = apps.find((a) => a._id === app._id) ?? app
  return (
    <LazySlot onErrorDismiss={onErrorDismiss}>
      <LazyShareAppModal
        open
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
        app={liveShareApp}
      />
    </LazySlot>
  )
}

function SharedOverlays() {
  const {
    activeStoryId,
    newAppSheetOpen,
    plansModalOpen,
    installSheet,
    domainsSheet,
    appSettingsSheet,
    shareSheet,
    connectionsModal,
    nearbySheet,
    previewSheetOpen,
  } = useWorkspaceUI()
  const {
    openStory,
    setNewAppSheetOpen,
    setPlansModalOpen,
    closeInstallSheet,
    closeDomainsSheet,
    closeAppSettingsSheet,
    closeShareSheet,
    closeConnectionsModal,
    openNearbySheet,
    closeNearbySheet,
    setPreviewSheetOpen,
    showToast,
  } = useWorkspaceActions()
  const failOverlay = (close: () => void) => () => {
    close()
    showToast('Could not load view. Please try again.', 'error')
  }

  const handleOpenNearbyFromInstall = () => {
    if (!installSheet) return
    const { app, platform: plat, downloadUrl, branchLabel, siblings } = installSheet
    const pool = siblings ?? app.deployments
    const iosUrl =
      plat === 'ios'
        ? (downloadUrl ?? pool.find((d) => d.platform === 'ios')?.url)
        : pool.find((d) => d.platform === 'ios')?.url
    const androidUrl =
      plat === 'android'
        ? (downloadUrl ?? pool.find((d) => d.platform === 'android')?.url)
        : pool.find((d) => d.platform === 'android')?.url
    openNearbySheet({ app, platform: plat, branchLabel, iosUrl, androidUrl })
  }

  return (
    <>
      {activeStoryId ? (
        <LazySlot onErrorDismiss={failOverlay(() => openStory(null))}>
          <LazyStoryPlayer />
        </LazySlot>
      ) : null}

      {newAppSheetOpen ? (
        <LazySlot onErrorDismiss={failOverlay(() => setNewAppSheetOpen(false))}>
          <LazyNewAppSheet />
        </LazySlot>
      ) : null}

      {plansModalOpen ? (
        <LazySlot onErrorDismiss={failOverlay(() => setPlansModalOpen(false))}>
          <LazyPlansModal />
        </LazySlot>
      ) : null}

      {installSheet?.platform === 'ios' ? (
        <LazySlot onErrorDismiss={failOverlay(closeInstallSheet)}>
          <LazyIosInstallModal
            open
            onOpenChange={(open) => {
              if (!open) closeInstallSheet()
            }}
            app={installSheet.app}
            downloadUrl={installSheet.downloadUrl}
            previewMode={installSheet.preview}
            onOpenNearby={platform === 'macos' ? handleOpenNearbyFromInstall : undefined}
          />
        </LazySlot>
      ) : null}

      {installSheet?.platform === 'android' ? (
        <LazySlot onErrorDismiss={failOverlay(closeInstallSheet)}>
          <LazyAndroidInstallModal
            open
            onOpenChange={(open) => {
              if (!open) closeInstallSheet()
            }}
            app={installSheet.app}
            downloadUrl={installSheet.downloadUrl}
            previewMode={installSheet.preview}
            onOpenNearby={platform === 'macos' ? handleOpenNearbyFromInstall : undefined}
          />
        </LazySlot>
      ) : null}

      {platform === 'macos' && nearbySheet ? (
        <LazySlot onErrorDismiss={failOverlay(closeNearbySheet)}>
          <LazyNearbyInstallModal
            open
            onOpenChange={(open) => {
              if (!open) closeNearbySheet()
            }}
            app={nearbySheet.app}
            branchLabel={nearbySheet.branchLabel}
            iosUrl={nearbySheet.iosUrl}
            androidUrl={nearbySheet.androidUrl}
            initialPlatform={nearbySheet.platform}
          />
        </LazySlot>
      ) : null}

      {domainsSheet ? (
        <LazySlot onErrorDismiss={failOverlay(closeDomainsSheet)}>
          <LazyDomainsModal
            open
            onOpenChange={(open) => {
              if (!open) closeDomainsSheet()
            }}
            app={domainsSheet.app}
          />
        </LazySlot>
      ) : null}

      {appSettingsSheet ? (
        <LazySlot onErrorDismiss={failOverlay(closeAppSettingsSheet)}>
          <LazyAppSettingsModal
            open
            onOpenChange={(open) => {
              if (!open) closeAppSettingsSheet()
            }}
            app={appSettingsSheet.app}
          />
        </LazySlot>
      ) : null}

      {shareSheet ? (
        <ShareAppModalHost
          app={shareSheet.app}
          onClose={closeShareSheet}
          onErrorDismiss={failOverlay(closeShareSheet)}
        />
      ) : null}

      {connectionsModal.open ? (
        <LazySlot onErrorDismiss={failOverlay(closeConnectionsModal)}>
          <LazyAccountConnectionsModal
            open
            initialSection={connectionsModal.section}
            onOpenChange={(open) => {
              if (!open) closeConnectionsModal()
            }}
          />
        </LazySlot>
      ) : null}

      {previewSheetOpen ? (
        <Sheet.Root open onOpenChange={setPreviewSheetOpen} snapPoints={[0.92]}>
          <Sheet.Viewport>
            <Sheet.Backdrop className="ds-sheet-backdrop" />
            <Sheet.Popup
              aria-label="Live app preview"
              className="ds-sheet-popup"
              style={{ height: '100%' }}
            >
              <SafeArea.View
                edges={['left', 'right', 'bottom']}
                style={{
                  flex: 1,
                  minHeight: 0,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                }}
              >
                <LazySlot
                  fallback={
                    <div className="flex flex-1 items-center justify-center p-6">
                      <DisposablLoader label="Loading preview" />
                    </div>
                  }
                >
                  <LazyWorkspaceRightPanel onClose={() => setPreviewSheetOpen(false)} compact />
                </LazySlot>
              </SafeArea.View>
            </Sheet.Popup>
          </Sheet.Viewport>
        </Sheet.Root>
      ) : null}

      <ToastViewport />
    </>
  )
}

function NativeTabsBody() {
  const { activeTab } = useWorkspaceUI()
  const { selectApp } = useWorkspaceActions()
  const { value: scheme } = useAppScheme()
  const systemScheme = useSystemScheme()
  const isIos = platform === 'ios'
  const isAndroid = platform === 'android'
  const androidColors = isAndroid ? getAndroidTabBarColors(scheme, systemScheme) : null

  return (
    <>
      <Tabs
        screenOptions={{
          headerShown: false,
          ...(isIos
            ? {
                tabBarActiveTintColor: scheme === 'dark' ? '#f8f5ef' : '#101a32',
              }
            : null),
          ...(isAndroid && androidColors
            ? {
                tabBarActiveTintColor: androidColors.activeTint,
                tabBarInactiveTintColor: androidColors.inactiveTint,
                tabBarStyle: {
                  backgroundColor: androidColors.background,
                },
              }
            : null),
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Chat',
            tabBarIcon: isIos
              ? { type: 'sfSymbol', name: 'bubble.left.and.bubble.right' }
              : ChatTabIcon,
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
  const { setActiveTab, startNewApp, focusAppsSearch } = useWorkspaceActions()
  const { onOpenSettings } = useWorkspaceUI()
  useCommand('app.new', startNewApp)
  useCommand('view.split', onToggleSplit)
  useCommand('nav.chat', () => setActiveTab('chat'))
  useCommand('nav.apps', () => setActiveTab('apps'))
  useCommand('nav.guides', () => setActiveTab('guides'))
  useCommand('apps.search', focusAppsSearch)
  useCommand('nav.settings', () => onOpenSettings?.(), { enabled: Boolean(onOpenSettings) })
  return null
}

function DesktopSidebarBody() {
  const duo = useDuoState()
  const router = useRouter()
  const pathname = usePathname()
  const {
    activeTab,
    watchedGuides,
    demoWorkspaceOpen,
    webLandingOpen,
    onOpenLogin,
    settingsPageOpen,
  } = useWorkspaceUI()
  const { selectedAppSlug, appSection, apps, isDemo } = useWorkspaceApps()
  const { connections, isAuthenticated, authLoading } = useWorkspaceBilling()
  const {
    selectApp,
    openAppSection,
    setWebLandingOpen,
    setActiveTab,
    sendChatMessage,
    generateUploadUrl,
    setChatDraft,
  } = useWorkspaceActions()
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
    () =>
      selectedAppSlug
        ? (apps.find(
            (a) =>
              a._id === selectedAppSlug || a.slug.toLowerCase() === selectedAppSlug.toLowerCase(),
          ) ?? null)
        : null,
    [apps, selectedAppSlug],
  )

  const routeAppId = platform === 'web' ? extractAppIdFromPath(pathname) : null

  if (
    platform === 'web' &&
    !isAuthenticated &&
    !demoWorkspaceOpen &&
    !webLandingOpen &&
    routeAppId
  ) {
    const sharedLoadingFallback = (
      <PublicPageShell activePage="showcase">
        <div className="ds-shared-state">
          <DisposablLoader label="Loading app" />
        </div>
      </PublicPageShell>
    )
    return (
      <>
        {authLoading ? (
          sharedLoadingFallback
        ) : (
          <LazySlot fallback={sharedLoadingFallback}>
            <LazySharedAppPage appId={routeAppId} />
          </LazySlot>
        )}
        <SharedOverlays />
      </>
    )
  }

  if (platform === 'web' && ((!isAuthenticated && !demoWorkspaceOpen) || webLandingOpen)) {
    const canSignIn = canUseLiveConvex()
    return (
      <>
        <LandingPage
          canSignIn={canSignIn}
          isSignedIn={isAuthenticated}
          onBackToStudio={isAuthenticated ? () => setWebLandingOpen(false) : undefined}
          onSignIn={() => {
            if (onOpenLogin) onOpenLogin()
            else router.push('/login')
          }}
          onSubmitPrompt={(prompt, files = []) => {
            if (!isAuthenticated) {
              setChatDraft(prompt)
              if (onOpenLogin) onOpenLogin()
              else router.push('/login')
              return
            }
            setWebLandingOpen(false)
            setActiveTab('chat')
            void (async () => {
              const uploaded =
                files.length > 0 ? await uploadPendingAttachments(files, generateUploadUrl) : []
              await sendChatMessage(prompt, uploaded)
            })()
          }}
        />
        <SharedOverlays />
      </>
    )
  }

  const isSettingsActive = settingsPageOpen || pathname === '/settings'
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
        : activeTab === 'chat'
          ? 'Disposabl'
          : activeTab === 'apps'
            ? 'Apps'
            : 'Guides'

  if (useSidebar) {
    const fixedStage = !isSettingsActive && (duo.isSplit || activeTab === 'chat')
    return (
      <>
        <DesktopCommandBindings onToggleSplit={duo.toggleSplit} />
        <div className="ds-root ds-desktop-surface">
          <DesktopRail
            duoActive={duo.isSplit}
            canToggleDuo={duo.canToggleSplit}
            onToggleDuo={duo.toggleSplit}
            unreadGuidesCount={unreadGuidesCount}
          />
          <div
            className={
              fixedStage ? 'ds-main-column h-dvh max-h-dvh overflow-hidden' : 'ds-main-column'
            }
          >
            {!duo.isSplit && !showDetailBack ? <DesktopTopBar title={topTitle} /> : null}
            {settingsPageOpen ? (
              <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
                <LazySlot
                  fallback={
                    <div className="flex flex-1 items-center justify-center p-6">
                      <DisposablLoader label="Loading settings" />
                    </div>
                  }
                >
                  <LazySettingsView embeddedPage />
                </LazySlot>
              </Scroll>
            ) : (
              <DuoContainer
                layout={duo}
                fullHeight={fixedStage}
                primary={
                  duo.isSplit ? (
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
                      <DesktopTopBar
                        title={
                          showDetailBack
                            ? 'Apps'
                            : activeTab === 'chat'
                              ? 'Chat'
                              : activeTab === 'apps'
                                ? 'Apps'
                                : 'Guides'
                        }
                        showBack={showDetailBack}
                        onBack={() => selectApp(null, true)}
                        splitPaneHeader
                      />
                      <div
                        style={{
                          flex: 1,
                          minHeight: 0,
                          overflow: 'hidden',
                          display: 'flex',
                          flexDirection: 'column',
                        }}
                      >
                        {activeTab === 'chat' ? (
                          <Slot />
                        ) : (
                          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ flexGrow: 1 }}>
                            <Slot />
                          </Scroll>
                        )}
                      </div>
                    </div>
                  ) : activeTab === 'chat' ? (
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
                    <LazySlot
                      fallback={
                        <div className="flex flex-1 items-center justify-center p-6">
                          <DisposablLoader label="Loading preview" />
                        </div>
                      }
                    >
                      <LazyWorkspaceRightPanel
                        onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
                        compact={duo.posture === 'duo-tabletop'}
                      />
                    </LazySlot>
                  ) : null
                }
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
          appContext={showDetailBack ? selectedApp : null}
          duoActive={duo.isSplit}
          canToggleDuo={duo.canToggleSplit}
          onToggleDuo={duo.toggleSplit}
          showBack={showDetailBack}
          onBack={() => selectApp(null, true)}
          showRailControls
        />
        {showDetailBack && selectedApp ? (
          <AppSectionBar
            app={selectedApp}
            value={appSection}
            onChange={(next) => openAppSection(selectedApp, next)}
          />
        ) : null}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: !isSettingsActive && activeTab === 'chat' ? 'hidden' : 'auto',
          }}
        >
          {settingsPageOpen && pathname !== '/settings' ? (
            <LazySlot
              fallback={
                <div className="flex flex-1 items-center justify-center p-6">
                  <DisposablLoader label="Loading settings" />
                </div>
              }
            >
              <LazySettingsView embeddedPage />
            </LazySlot>
          ) : (
            <Slot />
          )}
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
  signedIn,
  userLabel,
  onOpenSettings,
  onOpenLogin,
  onOpenPlans,
}: {
  mode: 'native-tabs' | 'sidebar'
  actions?: ReactNode
  signedIn?: boolean
  userLabel?: string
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
      if (tab === 'apps' && (pathname === '/apps' || pathname.startsWith('/apps/'))) return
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
        signedIn={signedIn}
        userLabel={userLabel}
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
  userLabel?: string
  scheme?: string
}) {
  return (
    <DuoRootProvider>
      <RoutedWorkspaceHost
        mode={platform === 'macos' ? 'sidebar' : 'native-tabs'}
        actions={props.actions}
        signedIn={props.signedIn}
        userLabel={props.userLabel}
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
  userLabel?: string
  scheme?: string
}) {
  return (
    <DuoRootProvider>
      <RoutedWorkspaceHost
        mode="sidebar"
        actions={props.actions}
        signedIn={props.signedIn}
        userLabel={props.userLabel}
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
  const { activeTab } = useWorkspaceUI()
  const { isDemo, selectedAppSlug, appSection, apps } = useWorkspaceApps()
  const { selectApp, openAppSection } = useWorkspaceActions()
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
    ? (apps.find(
        (a) => a._id === selectedAppSlug || a.slug.toLowerCase() === selectedAppSlug.toLowerCase(),
      ) ?? null)
    : null
  const showDetailBack =
    !duo.isSplit && tab === 'apps' && Boolean(selectedApp || (!isDemo && selectedAppSlug))
  useAndroidBack(showDetailBack && activeTab === 'apps', () => selectApp(null, false))
  const title = duo.isSplit
    ? 'Disposabl'
    : showDetailBack
      ? 'Apps'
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
        appContext={showDetailBack ? selectedApp : null}
        duoActive={duo.isSplit}
        canToggleDuo={duo.canToggleSplit}
        onToggleDuo={duo.toggleSplit}
        showBack={showDetailBack}
        onBack={() => selectApp(null, false)}
        noSafeTop={duo.posture === 'duo-tabletop'}
        showRailControls
      />
      {showDetailBack && selectedApp ? (
        <AppSectionBar
          app={selectedApp}
          value={appSection}
          onChange={(next) => openAppSection(selectedApp, next)}
        />
      ) : null}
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
          <LazySlot
            fallback={
              <div className="flex flex-1 items-center justify-center p-6">
                <DisposablLoader label="Loading preview" />
              </div>
            }
          >
            <LazyWorkspaceRightPanel
              onClose={!duo.isPhysicalDuo ? duo.closeSplit : undefined}
              compact={duo.posture === 'duo-tabletop'}
              safeTop={duo.posture !== 'duo-book' || platform === 'android'}
            />
          </LazySlot>
        }
      />
    )
  }

  return primaryPane
}
