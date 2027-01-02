import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Context,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { platform as runtimePlatform } from 'one'
import {
  devSurfaceCommand,
  findPlatformDeployment,
  isDevSurfacePlatform,
  resolveStoreUrl,
} from '../../lib/appDistribution'
import { registerMobileSettingsItem } from '../../lib/mobileSettingsRegistry'
import {
  copyText,
  hapticSelection,
  openExternalUrl,
  readStorage,
  writeStorage,
} from '../../lib/native'
import {
  resolveAppLiveUrl,
  type AppDeployment,
  type AppItem,
  type PlatformKey,
  type TabId,
} from '../../lib/types'
import {
  loadDraftPrompt,
  readInitialRoute,
  saveDraftPrompt,
  subscribeRoutePop,
  syncRouteUrl,
  type AppSection,
  type InstallQueryTarget,
} from '../../lib/urlSync'
import {
  useCanUseLiveConvex,
  useConvexAuth,
  useLiveWorkspaceData,
  useOfflineWorkspaceData,
  type SendAttachmentInput,
  type WorkspaceBackendData,
  type WorkspaceChatData,
} from '../../lib/workspaceData'
import type { SettingsFocusSection } from '../settings/SettingsView'

const WATCHED_GUIDES_KEY = 'disposabl.guides.watched.v1'

export type InstallSheetRequest = {
  app: AppItem
  platform: 'ios' | 'android'
  downloadUrl?: string
  preview?: boolean
  branchLabel?: string
  siblings?: AppDeployment[]
}
export type DomainsSheetRequest = { app: AppItem }
export type AppSettingsSheetRequest = { app: AppItem }
export type ShareSheetRequest = { app: AppItem }
export type NearbySheetRequest = {
  app: AppItem
  platform: 'ios' | 'android'
  branchLabel?: string
  iosUrl?: string
  androidUrl?: string
}
export type ToastNotice = { id: number; text: string; tone?: 'neutral' | 'success' | 'error' }

type OverlayState = {
  newAppSheetOpen: boolean
  webLandingOpen: boolean
  plansModalOpen: boolean
  settingsPageOpen: boolean
  installSheet: InstallSheetRequest | null
  domainsSheet: DomainsSheetRequest | null
  shareSheet: ShareSheetRequest | null
  connectionsModal: { open: boolean; section: SettingsFocusSection }
  nearbySheet: NearbySheetRequest | null
}

const INITIAL_OVERLAYS: OverlayState = {
  newAppSheetOpen: false,
  webLandingOpen: false,
  plansModalOpen: false,
  settingsPageOpen: false,
  installSheet: null,
  domainsSheet: null,
  shareSheet: null,
  connectionsModal: { open: false, section: 'overview' },
  nearbySheet: null,
}

const findAppByKey = (apps: readonly AppItem[], key: string | null | undefined) => {
  if (!key) return null
  const lower = key.toLowerCase()
  return apps.find((a) => a._id === key || a.slug.toLowerCase() === lower) ?? null
}
const safeSection = (app: AppItem | null | undefined, section: AppSection): AppSection =>
  section === 'settings' && (app?.access ?? 'owner') !== 'owner' ? 'details' : section

export type WorkspaceActionsValue = Pick<
  WorkspaceBackendData,
  | 'createApp'
  | 'deleteApp'
  | 'updateAppVisibility'
  | 'resumePreview'
  | 'connectProvider'
  | 'openCheckout'
  | 'refreshBalance'
  | 'refreshSandboxCanvas'
  | 'stopChatMessage'
  | 'reportContent'
  | 'generateUploadUrl'
> & {
  sendChatMessage: (
    text: string,
    attachments?: SendAttachmentInput[],
  ) => Promise<{ steered: boolean } | undefined>
  setActiveTab: (tab: TabId) => void
  selectApp: (slug: string | null, openAppsTab?: boolean) => void
  openAppSection: (appOrSlug: AppItem | string, section: AppSection) => void
  resetAppSectionToDetails: () => void
  focusAppsSearch: () => void
  consumeAppsSearchFocus: () => void
  setChatDraft: (next: string | ((prev: string) => string)) => void
  launchPromptInChat: (prompt: string, options?: { autoSend?: boolean }) => void
  markGuideWatched: (id: string) => void
  openStory: (id: string | null) => void
  setPreviewSheetOpen: (open: boolean) => void
  setNewAppSheetOpen: (open: boolean) => void
  setWebLandingOpen: (open: boolean) => void
  startNewApp: () => void
  setPlansModalOpen: (open: boolean) => void
  openPlans: () => void
  openInstallSheet: (req: InstallSheetRequest) => void
  openDomainsSheet: (req: DomainsSheetRequest) => void
  openAppSettingsSheet: (req: AppSettingsSheetRequest) => void
  openShareSheet: (req: ShareSheetRequest) => void
  openConnectionsModal: (section?: SettingsFocusSection) => void
  setSettingsPageOpen: (open: boolean) => void
  openNearbySheet: (req: NearbySheetRequest) => void
  patchOverlays: (patch: Partial<OverlayState>) => void
  openAppPlatform: (
    app: AppItem,
    target: PlatformKey,
    opts?: { dep?: AppDeployment; isPreview?: boolean; branchLabel?: string },
  ) => void
  showToast: (text: string, tone?: ToastNotice['tone']) => void
}

export type WorkspaceAppsValue = Pick<
  WorkspaceBackendData,
  'activeAppPreviews' | 'apps' | 'appsLoading' | 'isDemo' | 'chatActive' | 'sandboxCanvas'
> & {
  selectedAppSlug: string | null
  appSection: AppSection
  appInspectionSeq: number
  activeApp: AppItem | null
}

export type WorkspaceBillingValue = Pick<
  WorkspaceBackendData,
  'isAuthenticated' | 'userLabel' | 'credits' | 'activePlan' | 'connections' | 'connectionsLoaded'
> & { authLoading: boolean }

export type WorkspaceUIValue = OverlayState & {
  activeTab: TabId
  isSplit: boolean
  demoWorkspaceOpen: boolean
  pendingAppsSearchFocus: boolean
  watchedGuides: string[]
  activeStoryId: string | null
  previewSheetOpen: boolean
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
}

export type WorkspaceToastValue = { toast: ToastNotice | null }
export type WorkspaceContextValue = WorkspaceActionsValue &
  WorkspaceAppsValue &
  WorkspaceBillingValue &
  WorkspaceUIValue &
  WorkspaceToastValue

type ChatDraftValue = {
  chatDraft: string
  setChatDraft: (next: string | ((prev: string) => string)) => void
}

const WorkspaceActionsContext = createContext<WorkspaceActionsValue | null>(null)
const WorkspaceAppsContext = createContext<WorkspaceAppsValue | null>(null)
const WorkspaceBillingContext = createContext<WorkspaceBillingValue | null>(null)
const WorkspaceUIContext = createContext<WorkspaceUIValue | null>(null)
const WorkspaceToastContext = createContext<WorkspaceToastValue | null>(null)
const ChatMessagesContext = createContext<WorkspaceChatData | null>(null)
const ChatDraftContext = createContext<ChatDraftValue | null>(null)

type ProviderShellProps = {
  children: ReactNode
  actions?: ReactNode
  signedIn?: boolean
  demoMode?: boolean
  settingsRequested?: boolean
  userLabel?: string
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  isSplit?: boolean
  routeTab?: TabId
  onNavigateTab?: (tab: TabId) => void
}

function useHostState() {
  const [activeTab, setActiveTabState] = useState<TabId>('chat')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  return {
    activeTab,
    setActiveTabState,
    selectedAppSlug,
    setSelectedAppSlug,
    previewSheetOpen,
    setPreviewSheetOpen,
  }
}

function WorkspaceProviderInner(
  p: ProviderShellProps & {
    host: ReturnType<typeof useHostState>
    backend: WorkspaceBackendData
    authLoading?: boolean
  },
) {
  const { backend, host, authLoading = false } = p
  const {
    activeTab,
    setActiveTabState,
    selectedAppSlug,
    setSelectedAppSlug,
    previewSheetOpen,
    setPreviewSheetOpen,
  } = host
  const effectiveTab = p.routeTab ?? activeTab
  const [chatDraft, setChatDraftState] = useState('')
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const storyClosedAtRef = useRef(0)
  const didInitRef = useRef(false)

  const [overlays, setOverlays] = useState<OverlayState>(() => ({
    ...INITIAL_OVERLAYS,
    settingsPageOpen: Boolean(p.settingsRequested),
  }))
  const patchOverlays = useCallback(
    (patch: Partial<OverlayState>) => setOverlays((s) => ({ ...s, ...patch })),
    [],
  )
  const prevSettingsRequestedRef = useRef(Boolean(p.settingsRequested))
  useEffect(() => {
    const next = Boolean(p.settingsRequested)
    if (next !== prevSettingsRequestedRef.current) {
      prevSettingsRequestedRef.current = next
      patchOverlays({ settingsPageOpen: next })
    }
  }, [p.settingsRequested, patchOverlays])
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null)
  const [demoWorkspaceOpen, setDemoWorkspaceOpen] = useState(false)
  const [appSection, setAppSection] = useState<AppSection>('details')
  const [appInspectionSeq, setAppInspectionSeq] = useState(0)
  const [pendingInstallTarget, setPendingInstallTarget] = useState<{
    slug: string
    target: InstallQueryTarget
  } | null>(null)
  const [pendingAppRoute, setPendingAppRoute] = useState<{
    slug: string
    section: AppSection
  } | null>(null)
  const [toast, setToast] = useState<ToastNotice | null>(null)
  const [pendingAppsSearchFocus, setPendingAppsSearchFocus] = useState(false)
  const [watchedGuides, setWatchedGuides] = useState<string[]>([])

  const {
    apps,
    appsLoading,
    activeAppPreviews,
    isDemo,
    isAuthenticated,
    credits,
    activePlan,
    connections,
    connectionsLoaded,
    chatActive,
    sandboxCanvas,
    chat,
  } = backend

  useEffect(() => {
    if (didInitRef.current) return
    didInitRef.current = true
    try {
      const parsed = JSON.parse(readStorage(WATCHED_GUIDES_KEY) ?? '') as unknown
      if (Array.isArray(parsed) && parsed.length) setWatchedGuides(parsed as string[])
    } catch {}
    const initial = readInitialRoute()
    if (initial.demoRequested) setDemoWorkspaceOpen(true)
    if (initial.tab !== 'chat') {
      setActiveTabState(initial.tab)
      p.onNavigateTab?.(initial.tab)
    }
    if (initial.appSlug) {
      setSelectedAppSlug(initial.appSlug)
      setAppSection(initial.appSection)
      setPendingAppRoute({ slug: initial.appSlug, section: initial.appSection })
      if (initial.installTarget)
        setPendingInstallTarget({ slug: initial.appSlug, target: initial.installTarget })
    }
    const saved = loadDraftPrompt()
    if (saved) setChatDraftState(saved)
  }, [p.onNavigateTab, setActiveTabState, setSelectedAppSlug])

  const prevRouteModeRef = useRef({ tab: effectiveTab, isSplit: Boolean(p.isSplit) })
  useEffect(() => {
    const prev = prevRouteModeRef.current
    const isSplit = Boolean(p.isSplit)
    prevRouteModeRef.current = { tab: effectiveTab, isSplit }
    if (
      !isSplit &&
      effectiveTab !== 'apps' &&
      (prev.tab === 'apps' || prev.isSplit) &&
      appSection !== 'details'
    ) {
      setAppSection('details')
    }
  }, [appSection, effectiveTab, p.isSplit])

  useEffect(
    () => () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    },
    [],
  )

  const setChatDraft = useCallback((next: string | ((prev: string) => string)) => {
    setChatDraftState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      draftTimerRef.current = setTimeout(() => saveDraftPrompt(value), 250)
      return value
    })
  }, [])

  const openConnectionsModal = useCallback(
    (section: SettingsFocusSection = 'overview') => {
      hapticSelection()
      patchOverlays({ connectionsModal: { open: true, section } })
    },
    [patchOverlays],
  )

  useEffect(
    () =>
      registerMobileSettingsItem({
        label: 'Connections & sign-in',
        summary:
          [connections.appleAuth && 'Apple', connections.googleAuth && 'Google']
            .filter(Boolean)
            .join(' · ') || 'Configure',
        onOpen: () => openConnectionsModal('overview'),
      }),
    [connections.appleAuth, connections.googleAuth, openConnectionsModal],
  )

  useEffect(
    () =>
      subscribeRoutePop((route) => {
        const match = findAppByKey(apps, route.appSlug)
        if (match) {
          setSelectedAppSlug(match._id)
          setActiveTabState('apps')
          setAppSection(safeSection(match, route.appSection))
          return
        }
        setAppSection('details')
        if (route.hasExplicitTab) setActiveTabState(route.tab)
        if (route.appSlug) setSelectedAppSlug(route.appSlug)
        else if (route.tab === 'apps') setSelectedAppSlug(null)
      }),
    [apps, setActiveTabState, setSelectedAppSlug],
  )

  useEffect(() => {
    if (!apps.length) return
    if (pendingAppRoute) {
      const match = findAppByKey(apps, pendingAppRoute.slug)
      if (match) {
        setPendingAppRoute(null)
        setSelectedAppSlug(match._id)
        setAppSection(safeSection(match, pendingAppRoute.section))
      }
    }
    if (pendingInstallTarget) {
      const match = findAppByKey(apps, pendingInstallTarget.slug)
      if (match) {
        const { target } = pendingInstallTarget
        setPendingInstallTarget(null)
        if (runtimePlatform !== 'ios' && runtimePlatform !== 'android') {
          const dep = findPlatformDeployment(match.deployments, target)
          patchOverlays({ installSheet: { app: match, platform: target, downloadUrl: dep?.url } })
          syncRouteUrl('apps', match._id)
        }
      }
    }
  }, [apps, patchOverlays, pendingAppRoute, pendingInstallTarget, setSelectedAppSlug])

  const activeApp = useMemo(
    () => findAppByKey(apps, selectedAppSlug) ?? apps[0] ?? null,
    [apps, selectedAppSlug],
  )

  const showToast = (text: string, tone: ToastNotice['tone'] = 'neutral') => {
    const id = Date.now()
    setToast({ id, text, tone })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setToast((curr) => (curr?.id === id ? null : curr))
    }, 2400)
  }

  const selectApp = (slugOrId: string | null, openAppsTab = false) => {
    const key = slugOrId ? (findAppByKey(apps, slugOrId)?._id ?? slugOrId) : null
    patchOverlays({ settingsPageOpen: false, webLandingOpen: false })
    setSelectedAppSlug(key)
    if (!key || openAppsTab) setAppSection('details')
    if (openAppsTab) {
      setActiveTabState('apps')
      p.onNavigateTab?.('apps')
    } else if (p.settingsRequested) {
      p.onNavigateTab?.(effectiveTab)
    }
    queueMicrotask(() =>
      syncRouteUrl(openAppsTab ? 'apps' : effectiveTab, key, openAppsTab ? 'details' : appSection),
    )
  }

  const openAppSection = (appOrSlug: AppItem | string, section: AppSection) => {
    const targetApp = typeof appOrSlug === 'string' ? findAppByKey(apps, appOrSlug) : appOrSlug
    const routeKey = targetApp?._id ?? (typeof appOrSlug === 'string' ? appOrSlug : null)
    if (!routeKey) return
    const allowed = safeSection(targetApp, section)
    patchOverlays({
      settingsPageOpen: false,
      webLandingOpen: false,
      shareSheet: null,
      installSheet: null,
      domainsSheet: null,
    })
    setSelectedAppSlug(routeKey)
    setAppSection(allowed)
    setAppInspectionSeq((n) => n + 1)
    if (!p.isSplit) {
      setActiveTabState('apps')
      p.onNavigateTab?.('apps')
    } else if (p.settingsRequested) {
      p.onNavigateTab?.(effectiveTab)
    }
    queueMicrotask(() => syncRouteUrl('apps', routeKey, allowed))
  }

  const resetAppSectionToDetails = () => {
    setAppSection('details')
    if (selectedAppSlug) {
      queueMicrotask(() => syncRouteUrl(effectiveTab, selectedAppSlug, 'details'))
    }
  }

  const latestActionsRef = useRef<WorkspaceActionsValue>(null!)
  latestActionsRef.current = {
    setActiveTab: (tab) => {
      patchOverlays({ settingsPageOpen: false, webLandingOpen: false })
      const nextSection = !p.isSplit && tab !== 'apps' ? 'details' : appSection
      if (nextSection !== appSection) setAppSection(nextSection)
      setActiveTabState(tab)
      p.onNavigateTab?.(tab)
      queueMicrotask(() => syncRouteUrl(tab, tab === 'apps' ? selectedAppSlug : null, nextSection))
    },
    selectApp,
    openAppSection,
    resetAppSectionToDetails,
    focusAppsSearch: () => {
      selectApp(null, true)
      setPendingAppsSearchFocus(true)
    },
    consumeAppsSearchFocus: () => setPendingAppsSearchFocus(false),
    createApp: backend.createApp,
    deleteApp: backend.deleteApp,
    updateAppVisibility: backend.updateAppVisibility,
    resumePreview: backend.resumePreview,
    connectProvider: backend.connectProvider,
    openCheckout: backend.openCheckout,
    refreshBalance: backend.refreshBalance,
    refreshSandboxCanvas: backend.refreshSandboxCanvas,
    sendChatMessage: backend.sendChatMessage,
    stopChatMessage: backend.stopChatMessage,
    reportContent: backend.reportContent,
    generateUploadUrl: backend.generateUploadUrl,
    setChatDraft,
    launchPromptInChat: (prompt, options) => {
      const clean = prompt.trim()
      if (!clean) return
      setActiveTabState('chat')
      if (p.onNavigateTab) p.onNavigateTab('chat')
      else syncRouteUrl('chat', selectedAppSlug)
      if (options?.autoSend && !chatActive) {
        setChatDraft('')
        void backend.sendChatMessage(clean)
      } else {
        setChatDraft(clean)
        if (chatActive) showToast('Build active — send a message to steer', 'neutral')
      }
    },
    markGuideWatched: (id) =>
      setWatchedGuides((prev) => {
        if (prev.includes(id)) return prev
        const next = [...prev, id]
        writeStorage(WATCHED_GUIDES_KEY, JSON.stringify(next))
        return next
      }),
    openStory: (id) => {
      if (id === null) {
        storyClosedAtRef.current = Date.now()
        setActiveStoryId(null)
      } else if (Date.now() - storyClosedAtRef.current >= 320) setActiveStoryId(id)
    },
    setPreviewSheetOpen,
    setNewAppSheetOpen: (newAppSheetOpen) => patchOverlays({ newAppSheetOpen }),
    setWebLandingOpen: (webLandingOpen) => patchOverlays({ webLandingOpen }),
    startNewApp: () => {
      hapticSelection()
      patchOverlays(
        runtimePlatform === 'web' ? { webLandingOpen: true } : { newAppSheetOpen: true },
      )
    },
    setPlansModalOpen: (plansModalOpen) => patchOverlays({ plansModalOpen }),
    openPlans: () => {
      hapticSelection()
      if (p.onOpenPlans) p.onOpenPlans()
      else patchOverlays({ plansModalOpen: true })
    },
    openInstallSheet: (installSheet) => patchOverlays({ installSheet }),
    openDomainsSheet: (domainsSheet) => patchOverlays({ domainsSheet }),
    openAppSettingsSheet: (req) => openAppSection(req.app, 'settings'),
    openShareSheet: (shareSheet) => patchOverlays({ shareSheet }),
    openConnectionsModal,
    setSettingsPageOpen: (settingsPageOpen) => {
      patchOverlays({ settingsPageOpen })
      if (!settingsPageOpen && p.settingsRequested) p.onNavigateTab?.(effectiveTab)
    },
    openNearbySheet: (nearbySheet) => patchOverlays({ nearbySheet }),
    patchOverlays,
    openAppPlatform: (app, target, opts) => {
      hapticSelection()
      const dep = opts?.dep ?? findPlatformDeployment(app.deployments, target)
      const isStoreMobile = runtimePlatform === 'ios' || runtimePlatform === 'android'
      if (target === 'web') {
        void openExternalUrl(
          opts?.dep?.url ??
            resolveAppLiveUrl(app) ??
            dep?.url ??
            `https://${app.slug}.disposabl.xyz`,
        )
      } else if (target === 'ios' || target === 'android') {
        if (isStoreMobile) {
          const url = resolveStoreUrl(app, target, dep?.url)
          if (url) void openExternalUrl(url)
          else showToast('Store listing not available yet')
        } else {
          patchOverlays({
            installSheet: {
              app,
              platform: target,
              downloadUrl: dep?.url,
              preview: opts?.isPreview,
              branchLabel: opts?.branchLabel,
            },
          })
        }
      } else if (target === 'macos') {
        if (isStoreMobile) return
        if (dep?.url) void openExternalUrl(dep.url)
        else showToast('macOS build is packaging')
      } else if (isDevSurfacePlatform(target)) {
        void copyText(devSurfaceCommand(app.slug, target))
        showToast('Copied', 'success')
      }
    },
    showToast,
  }

  const stableActions = useMemo(
    () =>
      Object.fromEntries(
        Object.keys(latestActionsRef.current).map((k) => [
          k,
          (...args: unknown[]) =>
            (
              latestActionsRef.current[k as keyof WorkspaceActionsValue] as (
                ...a: unknown[]
              ) => unknown
            )(...args),
        ]),
      ) as WorkspaceActionsValue,
    [],
  )

  const appsValue = useMemo<WorkspaceAppsValue>(
    () => ({
      selectedAppSlug,
      appSection,
      appInspectionSeq,
      activeApp,
      activeAppPreviews,
      apps,
      appsLoading,
      isDemo,
      chatActive,
      sandboxCanvas,
    }),
    [
      selectedAppSlug,
      appSection,
      appInspectionSeq,
      activeApp,
      activeAppPreviews,
      apps,
      appsLoading,
      isDemo,
      chatActive,
      sandboxCanvas,
    ],
  )
  const userLabel = p.userLabel ?? backend.userLabel ?? null
  const billingValue = useMemo<WorkspaceBillingValue>(
    () => ({
      isAuthenticated,
      authLoading,
      userLabel,
      credits,
      activePlan,
      connections,
      connectionsLoaded,
    }),
    [isAuthenticated, authLoading, userLabel, credits, activePlan, connections, connectionsLoaded],
  )
  const effectiveDemoOpen = Boolean(p.demoMode) || demoWorkspaceOpen
  const uiValue = useMemo<WorkspaceUIValue>(
    () => ({
      ...overlays,
      activeTab: effectiveTab,
      isSplit: Boolean(p.isSplit),
      demoWorkspaceOpen: effectiveDemoOpen,
      pendingAppsSearchFocus,
      watchedGuides,
      activeStoryId,
      previewSheetOpen,
      actions: p.actions,
      onOpenSettings: p.onOpenSettings,
      onOpenLogin: p.onOpenLogin,
    }),
    [
      overlays,
      effectiveTab,
      p.isSplit,
      effectiveDemoOpen,
      pendingAppsSearchFocus,
      watchedGuides,
      activeStoryId,
      previewSheetOpen,
      p.actions,
      p.onOpenSettings,
      p.onOpenLogin,
    ],
  )
  const toastValue = useMemo<WorkspaceToastValue>(() => ({ toast }), [toast])
  const draftValue = useMemo<ChatDraftValue>(
    () => ({ chatDraft, setChatDraft }),
    [chatDraft, setChatDraft],
  )

  return (
    <WorkspaceActionsContext.Provider value={stableActions}>
      <WorkspaceAppsContext.Provider value={appsValue}>
        <WorkspaceBillingContext.Provider value={billingValue}>
          <WorkspaceUIContext.Provider value={uiValue}>
            <WorkspaceToastContext.Provider value={toastValue}>
              <ChatMessagesContext.Provider value={chat}>
                <ChatDraftContext.Provider value={draftValue}>
                  {p.children}
                </ChatDraftContext.Provider>
              </ChatMessagesContext.Provider>
            </WorkspaceToastContext.Provider>
          </WorkspaceUIContext.Provider>
        </WorkspaceBillingContext.Provider>
      </WorkspaceAppsContext.Provider>
    </WorkspaceActionsContext.Provider>
  )
}

function LiveWorkspaceHost({
  liveAuthenticated = true,
  ...props
}: ProviderShellProps & { liveAuthenticated?: boolean }) {
  const host = useHostState()
  const tab = props.routeTab ?? host.activeTab
  const backend = useLiveWorkspaceData(host.selectedAppSlug, {
    chatVisible: tab === 'chat' || Boolean(props.isSplit),
    previewsVisible: tab === 'apps' || Boolean(props.isSplit) || host.previewSheetOpen,
    studioPreviewOpen: Boolean(props.isSplit) || host.previewSheetOpen,
    authReady: liveAuthenticated,
  })
  return <WorkspaceProviderInner {...props} host={host} backend={backend} />
}

const subscribeDemoRoute = (cb: () => void) => subscribeRoutePop(() => cb())
const readDemoRequested = () => readInitialRoute().demoRequested

function OfflineWorkspaceHost({
  authLoading = false,
  ...props
}: ProviderShellProps & { authLoading?: boolean }) {
  const host = useHostState()
  const webDemoRequested = useSyncExternalStore(subscribeDemoRoute, readDemoRequested, () => false)
  const demoMode = Boolean(props.demoMode) || webDemoRequested
  const backend = useOfflineWorkspaceData(host.selectedAppSlug, {
    onRequireLogin: props.onOpenLogin,
    demo: demoMode,
  })
  return (
    <WorkspaceProviderInner
      {...props}
      demoMode={demoMode}
      host={host}
      authLoading={authLoading}
      backend={backend}
    />
  )
}

class WorkspaceErrorBoundary extends Component<
  { resetKey?: string; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[WorkspaceErrorBoundary]', error, info.componentStack)
  }
  componentDidUpdate(prevProps: { resetKey?: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey)
      this.setState({ hasError: false })
  }
  render() {
    if (!this.state.hasError) return this.props.children
    return (
      <div
        role="alert"
        className="flex min-h-full flex-1 flex-col items-center justify-center gap-3 bg-ds-bg p-6 text-center text-ds-ink"
      >
        <div className="text-base font-semibold">Couldn’t load your workspace</div>
        <button
          type="button"
          className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg border-0 bg-ds-inverse px-5 font-sans text-[13px] font-medium text-ds-inverse-ink select-none hover:opacity-90 active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
          onClick={() => this.setState({ hasError: false })}
        >
          Try again
        </button>
      </div>
    )
  }
}

function AuthAwareWorkspaceHost(props: ProviderShellProps) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [wasLive, setWasLive] = useState(() => isAuthenticated || Boolean(props.signedIn))
  useEffect(() => {
    if (isAuthenticated || props.signedIn) setWasLive(true)
    else if (!isLoading) setWasLive(false)
  }, [isAuthenticated, isLoading, props.signedIn])
  return isAuthenticated || props.signedIn || (isLoading && wasLive) ? (
    <LiveWorkspaceHost {...props} liveAuthenticated={isAuthenticated} />
  ) : (
    <OfflineWorkspaceHost {...props} authLoading={isLoading} />
  )
}

export function WorkspaceProvider(props: ProviderShellProps) {
  const liveConvex = useCanUseLiveConvex()
  if (!liveConvex) return <OfflineWorkspaceHost {...props} />
  return (
    <WorkspaceErrorBoundary resetKey={props.signedIn ? 'signed-in' : 'signed-out'}>
      <AuthAwareWorkspaceHost {...props} />
    </WorkspaceErrorBoundary>
  )
}

function useReq<T>(ctx: Context<T | null>, name: string): T {
  const v = useContext(ctx)
  if (!v) throw new Error(`${name} must be used inside WorkspaceProvider`)
  return v
}

export const useWorkspaceActions = () => useReq(WorkspaceActionsContext, 'useWorkspaceActions')
export const useWorkspaceApps = () => useReq(WorkspaceAppsContext, 'useWorkspaceApps')
export const useWorkspaceBilling = () => useReq(WorkspaceBillingContext, 'useWorkspaceBilling')
export const useWorkspaceUI = () => useReq(WorkspaceUIContext, 'useWorkspaceUI')
export const useWorkspaceToast = () => useReq(WorkspaceToastContext, 'useWorkspaceToast')
export const useChatMessages = () => useReq(ChatMessagesContext, 'useChatMessages')
export const useChatDraft = () => useReq(ChatDraftContext, 'useChatDraft')

export function useWorkspace(): WorkspaceContextValue {
  const actions = useWorkspaceActions()
  const apps = useWorkspaceApps()
  const billing = useWorkspaceBilling()
  const ui = useWorkspaceUI()
  const { toast } = useWorkspaceToast()
  return useMemo(
    () => ({ ...actions, ...apps, ...billing, ...ui, toast }),
    [actions, apps, billing, ui, toast],
  )
}
