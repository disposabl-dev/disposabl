import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { platform as runtimePlatform } from 'one'
import {
  devSurfaceCommand,
  findPlatformDeployment,
  isDevSurfacePlatform,
  resolveStoreUrl,
} from '../../lib/appDistribution'
import {
  copyText,
  hapticSelection,
  openExternalUrl,
  readStorage,
  writeStorage,
} from '../../lib/native'
import type { StoreKind } from '../../lib/publishingData'
import type { SettingsFocusSection } from '../settings/SettingsView'
import { registerMobileSettingsItem } from '@disposabl/kit/client/mobile-settings'
import type {
  AppDeployment,
  AppItem,
  AppPreviewItem,
  ConnectionsState,
  PlatformKey,
  TabId,
} from '../../lib/types'
import {
  loadDraftPrompt,
  readInitialRoute,
  resumePendingShareToken,
  saveDraftPrompt,
  subscribeRoutePop,
  syncRouteUrl,
  type AppSection,
  type InstallQueryTarget,
} from '../../lib/urlSync'
import {
  canUseLiveConvex,
  useConvexAuth,
  useLiveWorkspaceData,
  useOfflineWorkspaceData,
  type SendAttachmentInput,
  type WorkspaceBackendData,
  type WorkspaceChatData,
} from '../../lib/workspaceData'

const WATCHED_GUIDES_KEY = 'disposabl.guides.watched.v1'

export type InstallSheetRequest = {
  app: AppItem
  platform: 'ios' | 'android'
  downloadUrl?: string
  preview?: boolean
  branchLabel?: string
  siblings?: AppDeployment[]
}

export type PublishSheetRequest = {
  app: AppItem
  store: StoreKind
}

export type DomainsSheetRequest = {
  app: AppItem
}

export type AppSettingsSheetRequest = {
  app: AppItem
}

export type NearbySheetRequest = {
  app: AppItem
  platform: 'ios' | 'android'
  branchLabel?: string
  iosUrl?: string
  androidUrl?: string
}

export type ToastNotice = {
  id: number
  text: string
  tone?: 'neutral' | 'success' | 'error'
}

export type WorkspaceContextValue = {
  activeTab: TabId
  setActiveTab: (tab: TabId) => void
  isSplit: boolean
  selectedAppSlug: string | null
  selectApp: (slug: string | null, openAppsTab?: boolean) => void
  appSection: AppSection
  openAppSection: (appOrSlug: AppItem | string, section: AppSection) => void
  demoWorkspaceOpen: boolean
  setDemoWorkspaceOpen: (open: boolean) => void
  pendingAppsSearchFocus: boolean
  focusAppsSearch: () => void
  consumeAppsSearchFocus: () => void
  activeApp: AppItem | null
  activeAppPreviews: AppPreviewItem[]
  apps: AppItem[]
  appsLoading: boolean
  isDemo: boolean
  isAuthenticated: boolean
  userLabel: string | null
  credits: number | null
  activePlan: string | null
  createApp: (input: {
    name: string
    platforms: PlatformKey[]
    features: Array<'authentication'>
  }) => Promise<string>
  deleteApp: (appId: string) => Promise<void>
  connections: ConnectionsState
  connectionsLoaded: boolean
  connectProvider: (
    provider: 'github' | 'convex',
  ) => Promise<{ url: string; fallbackUrl?: string } | null>
  openCheckout: (productId: string) => Promise<string | null>
  refreshBalance: () => Promise<void>
  chatActive: boolean
  sendChatMessage: (
    text: string,
    attachments?: SendAttachmentInput[],
  ) => Promise<{ steered: boolean } | undefined>
  stopChatMessage: () => Promise<void>
  reportContent: (messageId: string, excerpt: string) => Promise<void>
  generateUploadUrl: (contentType?: string) => Promise<{
    fileId: string
    url: string
    method: 'PUT' | 'POST'
    contentType: string
  } | null>
  resolveDownloadUrl: (appId: string, url: string) => Promise<string>
  setChatDraft: (next: string | ((prev: string) => string)) => void
  launchPromptInChat: (prompt: string, options?: { autoSend?: boolean }) => void
  watchedGuides: string[]
  markGuideWatched: (id: string) => void
  activeStoryId: string | null
  openStory: (id: string | null) => void
  previewSheetOpen: boolean
  setPreviewSheetOpen: (open: boolean) => void
  newAppSheetOpen: boolean
  setNewAppSheetOpen: (open: boolean) => void
  webLandingOpen: boolean
  setWebLandingOpen: (open: boolean) => void
  startNewApp: () => void
  plansModalOpen: boolean
  setPlansModalOpen: (open: boolean) => void
  openPlans: () => void
  installSheet: InstallSheetRequest | null
  openInstallSheet: (req: InstallSheetRequest) => void
  closeInstallSheet: () => void
  publishSheet: PublishSheetRequest | null
  openPublishSheet: (req: PublishSheetRequest) => void
  closePublishSheet: () => void
  domainsSheet: DomainsSheetRequest | null
  openDomainsSheet: (req: DomainsSheetRequest) => void
  closeDomainsSheet: () => void
  appSettingsSheet: AppSettingsSheetRequest | null
  openAppSettingsSheet: (req: AppSettingsSheetRequest) => void
  closeAppSettingsSheet: () => void
  connectionsModal: { open: boolean; section: SettingsFocusSection }
  openConnectionsModal: (section?: SettingsFocusSection) => void
  closeConnectionsModal: () => void
  settingsPageOpen: boolean
  setSettingsPageOpen: (open: boolean) => void
  nearbySheet: NearbySheetRequest | null
  openNearbySheet: (req: NearbySheetRequest) => void
  closeNearbySheet: () => void
  openAppPlatform: (
    app: AppItem,
    target: PlatformKey,
    opts?: { dep?: AppDeployment; isPreview?: boolean; branchLabel?: string },
  ) => void
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  toast: ToastNotice | null
  showToast: (text: string, tone?: ToastNotice['tone']) => void
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)
const ChatMessagesContext = createContext<WorkspaceChatData | null>(null)
const ChatDraftContext = createContext<{
  chatDraft: string
  setChatDraft: (next: string | ((prev: string) => string)) => void
} | null>(null)

type ProviderShellProps = {
  children: ReactNode
  actions?: ReactNode
  userLabel?: string
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  onOpenPlans?: () => void
  isSplit?: boolean
  routeTab?: TabId
  onNavigateTab?: (tab: TabId) => void
}

function WorkspaceProviderInner({
  backend,
  activeTab,
  setActiveTabState,
  selectedAppSlug,
  setSelectedAppSlug,
  previewSheetOpen,
  setPreviewSheetOpen,
  children,
  actions,
  userLabel: userLabelProp,
  onOpenSettings,
  onOpenLogin,
  onOpenPlans,
  isSplit,
  routeTab,
  onNavigateTab,
}: ProviderShellProps & {
  backend: WorkspaceBackendData
  activeTab: TabId
  setActiveTabState: (tab: TabId) => void
  selectedAppSlug: string | null
  setSelectedAppSlug: (slug: string | null) => void
  previewSheetOpen: boolean
  setPreviewSheetOpen: (open: boolean) => void
}) {
  const effectiveTab = routeTab ?? activeTab
  const [chatDraft, setChatDraftState] = useState<string>('')
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null)
  const storyClosedAtRef = useRef(0)
  const openStory = useCallback((id: string | null) => {
    if (id === null) {
      storyClosedAtRef.current = Date.now()
      setActiveStoryId(null)
      return
    }
    if (Date.now() - storyClosedAtRef.current < 320) return
    setActiveStoryId(id)
  }, [])
  const [newAppSheetOpen, setNewAppSheetOpen] = useState(false)
  const [webLandingOpen, setWebLandingOpen] = useState(false)
  const [demoWorkspaceOpen, setDemoWorkspaceOpen] = useState(() => readInitialRoute().demoRequested)
  const [appSection, setAppSection] = useState<AppSection>('details')
  const [plansModalOpen, setPlansModalOpen] = useState(false)
  const [installSheet, setInstallSheet] = useState<InstallSheetRequest | null>(null)
  const [publishSheet, setPublishSheet] = useState<PublishSheetRequest | null>(null)
  const [domainsSheet, setDomainsSheet] = useState<DomainsSheetRequest | null>(null)
  const [appSettingsSheet, setAppSettingsSheet] = useState<AppSettingsSheetRequest | null>(null)
  const [connectionsModal, setConnectionsModal] = useState<{
    open: boolean
    section: SettingsFocusSection
  }>({ open: false, section: 'overview' })
  const [settingsPageOpen, setSettingsPageOpen] = useState(false)
  const [nearbySheet, setNearbySheet] = useState<NearbySheetRequest | null>(null)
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

  const didInitRef = useRef(false)

  useEffect(() => {
    if (didInitRef.current) return
    didInitRef.current = true
    try {
      const raw = readStorage(WATCHED_GUIDES_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as string[]
        if (Array.isArray(parsed) && parsed.length > 0) setWatchedGuides(parsed)
      }
    } catch {
      // Ignore malformed storage entries.
    }
    const initial = readInitialRoute()
    if (initial.demoRequested) setDemoWorkspaceOpen(true)
    if (initial.tab !== 'chat') {
      setActiveTabState(initial.tab)
      onNavigateTab?.(initial.tab)
    }
    if (initial.appSlug) {
      setSelectedAppSlug(initial.appSlug)
      setAppSection(initial.appSection)
      setPendingAppRoute({ slug: initial.appSlug, section: initial.appSection })
    }
    if (initial.appSlug && initial.installTarget) {
      setPendingInstallTarget({ slug: initial.appSlug, target: initial.installTarget })
    }
    const saved = loadDraftPrompt()
    if (saved) setChatDraftState(saved)
  }, [onNavigateTab, setActiveTabState, setSelectedAppSlug])

  useEffect(() => {
    return () => {
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current)
    }
  }, [])

  const showToast = useCallback((text: string, tone: ToastNotice['tone'] = 'neutral') => {
    const id = Date.now()
    setToast({ id, text, tone })
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr))
    }, 2400)
  }, [])

  const openPlans = useCallback(() => {
    hapticSelection()
    if (onOpenPlans) {
      onOpenPlans()
      return
    }
    setPlansModalOpen(true)
  }, [onOpenPlans])

  const setActiveTab = useCallback(
    (tab: TabId) => {
      setSettingsPageOpen(false)
      setWebLandingOpen(false)
      setActiveTabState(tab)
      if (onNavigateTab) {
        onNavigateTab(tab)
      }
      queueMicrotask(() => {
        syncRouteUrl(tab, tab === 'apps' ? selectedAppSlug : null, appSection)
      })
    },
    [appSection, onNavigateTab, selectedAppSlug, setActiveTabState],
  )

  const selectApp = useCallback(
    (slug: string | null, openAppsTab = false) => {
      setSettingsPageOpen(false)
      setWebLandingOpen(false)
      setSelectedAppSlug(slug)
      if (!slug) {
        setAppSection('details')
        setPublishSheet(null)
      }
      if (openAppsTab) {
        const nextSection: AppSection = slug ? 'details' : 'details'
        setAppSection(nextSection)
        setPublishSheet(null)
        setActiveTabState('apps')
        if (onNavigateTab) onNavigateTab('apps')
        queueMicrotask(() => syncRouteUrl('apps', slug, nextSection))
      } else {
        queueMicrotask(() => syncRouteUrl(effectiveTab, slug, appSection))
      }
    },
    [appSection, effectiveTab, onNavigateTab, setActiveTabState, setSelectedAppSlug],
  )

  const focusAppsSearch = useCallback(() => {
    selectApp(null, true)
    setPendingAppsSearchFocus(true)
  }, [selectApp])

  const consumeAppsSearchFocus = useCallback(() => {
    setPendingAppsSearchFocus(false)
  }, [])

  const setChatDraft = useCallback((next: string | ((prev: string) => string)) => {
    setChatDraftState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current)
      draftSaveTimerRef.current = setTimeout(() => saveDraftPrompt(value), 250)
      return value
    })
  }, [])

  const {
    apps,
    appsLoading,
    activeAppPreviews,
    isDemo,
    isAuthenticated,
    userLabel: backendUserLabel,
    credits,
    activePlan,
    createApp,
    deleteApp,
    connections,
    connectionsLoaded,
    connectProvider,
    openCheckout,
    refreshBalance,
    chatActive,
    sendChatMessage,
    stopChatMessage,
    reportContent,
    generateUploadUrl,
    resolveDownloadUrl,
    chat,
  } = backend

  // Resume a group share invite after OAuth/email sign-up returns to the app shell.
  useEffect(() => {
    if (!isAuthenticated) return
    resumePendingShareToken()
  }, [isAuthenticated])

  const userLabel = userLabelProp ?? backendUserLabel ?? null

  const startNewApp = useCallback(() => {
    hapticSelection()
    if (runtimePlatform === 'web') {
      setWebLandingOpen(true)
      return
    }
    setNewAppSheetOpen(true)
  }, [])

  const launchPromptInChat = useCallback(
    (prompt: string, options?: { autoSend?: boolean }) => {
      const clean = prompt.trim()
      if (!clean) return
      setActiveTabState('chat')
      if (onNavigateTab) onNavigateTab('chat')
      else syncRouteUrl('chat', selectedAppSlug)
      if (options?.autoSend && !chatActive) {
        setChatDraft('')
        void sendChatMessage(clean)
      } else {
        setChatDraft(clean)
        if (chatActive) {
          showToast('Build active — send a message to steer', 'neutral')
        }
      }
    },
    [
      chatActive,
      onNavigateTab,
      selectedAppSlug,
      sendChatMessage,
      setActiveTabState,
      setChatDraft,
      showToast,
    ],
  )

  const markGuideWatched = useCallback((id: string) => {
    setWatchedGuides((prev) => {
      if (prev.includes(id)) return prev
      const next = [...prev, id]
      writeStorage(WATCHED_GUIDES_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  const activeApp = useMemo(() => {
    if (selectedAppSlug) {
      const found = apps.find((a) => a.slug === selectedAppSlug)
      if (found) return found
    }
    return apps[0] ?? null
  }, [apps, selectedAppSlug])

  const openAppSection = useCallback(
    (appOrSlug: AppItem | string, section: AppSection) => {
      const targetApp =
        typeof appOrSlug === 'string'
          ? (apps.find(
              (a) => a.slug.toLowerCase() === appOrSlug.toLowerCase() || a._id === appOrSlug,
            ) ?? null)
          : appOrSlug
      const slug = targetApp?.slug ?? (typeof appOrSlug === 'string' ? appOrSlug : null)
      if (!slug) return
      setSettingsPageOpen(false)
      setWebLandingOpen(false)
      setAppSettingsSheet(null)
      setInstallSheet(null)
      setDomainsSheet(null)
      setSelectedAppSlug(slug)
      setAppSection(section)
      if (section === 'publish' && targetApp) {
        setPublishSheet({
          app: targetApp,
          store: targetApp.platforms.includes('ios') ? 'apple' : 'play',
        })
      } else {
        setPublishSheet(null)
      }
      if (!isSplit) {
        setActiveTabState('apps')
        if (onNavigateTab) onNavigateTab('apps')
      }
      queueMicrotask(() => syncRouteUrl('apps', slug, section))
    },
    [apps, isSplit, onNavigateTab, setActiveTabState, setSelectedAppSlug],
  )

  const closeInstallSheet = useCallback(() => setInstallSheet(null), [])
  const openPublishSheet = useCallback(
    (req: PublishSheetRequest) => {
      openAppSection(req.app, 'publish')
      setPublishSheet(req)
    },
    [openAppSection],
  )
  const closePublishSheet = useCallback(() => {
    setPublishSheet(null)
    setAppSection('details')
    queueMicrotask(() => syncRouteUrl('apps', selectedAppSlug, 'details'))
  }, [selectedAppSlug])
  const openAppSettingsSheet = useCallback(
    (req: AppSettingsSheetRequest) => {
      openAppSection(req.app, 'settings')
    },
    [openAppSection],
  )
  useEffect(() => {
    return subscribeRoutePop((route) => {
      if (route.appSlug) {
        const match = apps.find(
          (a) => a.slug.toLowerCase() === route.appSlug!.toLowerCase() || a._id === route.appSlug,
        )
        if (match) {
          setSelectedAppSlug(match.slug)
          setActiveTabState('apps')
          setAppSection(route.appSection)
          setPublishSheet(
            route.appSection === 'publish'
              ? { app: match, store: match.platforms.includes('ios') ? 'apple' : 'play' }
              : null,
          )
          return
        }
      }
      setPublishSheet(null)
      setAppSection('details')
      if (route.hasExplicitTab) setActiveTabState(route.tab)
      if (route.appSlug) setSelectedAppSlug(route.appSlug)
      else if (route.tab === 'apps') setSelectedAppSlug(null)
    })
  }, [apps, setActiveTabState, setSelectedAppSlug])
  const closeDomainsSheet = useCallback(() => setDomainsSheet(null), [])
  const closeAppSettingsSheet = useCallback(() => setAppSettingsSheet(null), [])
  const openConnectionsModal = useCallback((section: SettingsFocusSection = 'overview') => {
    hapticSelection()
    setConnectionsModal({ open: true, section })
  }, [])
  const closeConnectionsModal = useCallback(
    () => setConnectionsModal((curr) => ({ ...curr, open: false })),
    [],
  )
  const closeNearbySheet = useCallback(() => setNearbySheet(null), [])

  useEffect(() => {
    return registerMobileSettingsItem({
      label: 'Connections & sign-in',
      summary:
        connections.appleAuth || connections.googleAuth
          ? [connections.appleAuth ? 'Apple' : '', connections.googleAuth ? 'Google' : '']
              .filter(Boolean)
              .join(' · ')
          : 'Configure',
      onOpen: () => openConnectionsModal('overview'),
    })
  }, [connections.appleAuth, connections.googleAuth, openConnectionsModal])

  const openAppPlatform = useCallback(
    (
      app: AppItem,
      target: PlatformKey,
      opts?: { dep?: AppDeployment; isPreview?: boolean; branchLabel?: string },
    ) => {
      hapticSelection()
      const dep = opts?.dep ?? findPlatformDeployment(app.deployments, target)
      const isStoreMobile = runtimePlatform === 'ios' || runtimePlatform === 'android'
      if (target === 'web') {
        const url = dep?.url ?? `https://${app.slug}.disposabl.xyz`
        void openExternalUrl(url)
        return
      }
      if (target === 'ios' || target === 'android') {
        if (isStoreMobile) {
          const officialUrl = resolveStoreUrl(app, target, dep?.url)
          if (officialUrl) {
            void openExternalUrl(officialUrl)
          } else if (app.access !== 'member') {
            setPublishSheet({ app, store: target === 'ios' ? 'apple' : 'play' })
          } else {
            showToast(
              target === 'ios'
                ? 'Not published to TestFlight or App Store yet'
                : 'Not published to Google Play yet',
            )
          }
          return
        }
        setInstallSheet({
          app,
          platform: target,
          downloadUrl: dep?.url,
          preview: opts?.isPreview,
          branchLabel: opts?.branchLabel,
        })
        return
      }
      if (target === 'macos') {
        if (isStoreMobile) return
        if (dep?.url) void openExternalUrl(dep.url)
        else showToast('macOS build is packaging')
        return
      }
      if (isDevSurfacePlatform(target)) {
        void copyText(devSurfaceCommand(app.slug, target))
        showToast('Copied', 'success')
      }
    },
    [showToast],
  )

  useEffect(() => {
    if (!pendingAppRoute || !apps.length) return
    const match = apps.find(
      (a) =>
        a.slug.toLowerCase() === pendingAppRoute.slug.toLowerCase() ||
        a._id === pendingAppRoute.slug,
    )
    if (!match) return
    setPendingAppRoute(null)
    setSelectedAppSlug(match.slug)
    setAppSection(pendingAppRoute.section)
    if (pendingAppRoute.section === 'publish') {
      setPublishSheet({ app: match, store: match.platforms.includes('ios') ? 'apple' : 'play' })
    }
  }, [apps, pendingAppRoute, setSelectedAppSlug])

  useEffect(() => {
    if (!pendingInstallTarget || !apps.length) return
    const match = apps.find((a) => a.slug === pendingInstallTarget.slug)
    if (!match) return
    const target = pendingInstallTarget.target
    setPendingInstallTarget(null)
    if (runtimePlatform !== 'ios' && runtimePlatform !== 'android') {
      const dep = findPlatformDeployment(match.deployments, target)
      setInstallSheet({ app: match, platform: target, downloadUrl: dep?.url })
      syncRouteUrl('apps', match.slug)
    }
  }, [apps, pendingInstallTarget])

  const draftValue = useMemo(() => ({ chatDraft, setChatDraft }), [chatDraft, setChatDraft])

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      activeTab: effectiveTab,
      setActiveTab,
      isSplit: Boolean(isSplit),
      selectedAppSlug,
      selectApp,
      appSection,
      openAppSection,
      demoWorkspaceOpen,
      setDemoWorkspaceOpen,
      pendingAppsSearchFocus,
      focusAppsSearch,
      consumeAppsSearchFocus,
      activeApp,
      activeAppPreviews,
      apps,
      appsLoading,
      isDemo,
      isAuthenticated,
      userLabel,
      credits,
      activePlan,
      createApp,
      deleteApp,
      connections,
      connectionsLoaded,
      connectProvider,
      openCheckout,
      refreshBalance,
      chatActive,
      sendChatMessage,
      stopChatMessage,
      reportContent,
      generateUploadUrl,
      resolveDownloadUrl,
      setChatDraft,
      launchPromptInChat,
      watchedGuides,
      markGuideWatched,
      activeStoryId,
      openStory,
      previewSheetOpen,
      setPreviewSheetOpen,
      newAppSheetOpen,
      setNewAppSheetOpen,
      webLandingOpen,
      setWebLandingOpen,
      startNewApp,
      plansModalOpen,
      setPlansModalOpen,
      openPlans,
      installSheet,
      openInstallSheet: setInstallSheet,
      closeInstallSheet,
      publishSheet,
      openPublishSheet,
      closePublishSheet,
      domainsSheet,
      openDomainsSheet: setDomainsSheet,
      closeDomainsSheet,
      appSettingsSheet,
      openAppSettingsSheet,
      closeAppSettingsSheet,
      connectionsModal,
      openConnectionsModal,
      closeConnectionsModal,
      settingsPageOpen,
      setSettingsPageOpen,
      nearbySheet,
      openNearbySheet: setNearbySheet,
      closeNearbySheet,
      openAppPlatform,
      actions,
      onOpenSettings,
      onOpenLogin,
      toast,
      showToast,
    }),
    [
      actions,
      activeApp,
      activeAppPreviews,
      activePlan,
      activeStoryId,
      appSection,
      appSettingsSheet,
      apps,
      appsLoading,
      closeAppSettingsSheet,
      closeConnectionsModal,
      connectionsModal,
      demoWorkspaceOpen,
      openAppSection,
      openAppSettingsSheet,
      openConnectionsModal,
      settingsPageOpen,
      chatActive,
      closeInstallSheet,
      closeNearbySheet,
      closePublishSheet,
      closeDomainsSheet,
      connectProvider,
      connections,
      connectionsLoaded,
      consumeAppsSearchFocus,
      createApp,
      credits,
      deleteApp,
      effectiveTab,
      focusAppsSearch,
      generateUploadUrl,
      resolveDownloadUrl,
      installSheet,
      isAuthenticated,
      isDemo,
      isSplit,
      launchPromptInChat,
      markGuideWatched,
      nearbySheet,
      newAppSheetOpen,
      onOpenLogin,
      onOpenSettings,
      openAppPlatform,
      openCheckout,
      refreshBalance,
      openPlans,
      openStory,
      pendingAppsSearchFocus,
      plansModalOpen,
      previewSheetOpen,
      publishSheet,
      domainsSheet,
      reportContent,
      selectApp,
      selectedAppSlug,
      sendChatMessage,
      setActiveTab,
      setChatDraft,
      setPreviewSheetOpen,
      showToast,
      startNewApp,
      stopChatMessage,
      toast,
      userLabel,
      watchedGuides,
      webLandingOpen,
    ],
  )

  return (
    <WorkspaceContext.Provider value={value}>
      <ChatMessagesContext.Provider value={chat}>
        <ChatDraftContext.Provider value={draftValue}>{children}</ChatDraftContext.Provider>
      </ChatMessagesContext.Provider>
    </WorkspaceContext.Provider>
  )
}

function LiveWorkspaceHost(props: ProviderShellProps) {
  const [activeTab, setActiveTabState] = useState<TabId>('chat')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  const backend = useLiveWorkspaceData(selectedAppSlug, {
    chatVisible: (props.routeTab ?? activeTab) === 'chat' || Boolean(props.isSplit),
    previewsVisible:
      (props.routeTab ?? activeTab) === 'apps' || Boolean(props.isSplit) || previewSheetOpen,
  })
  return (
    <WorkspaceProviderInner
      {...props}
      backend={backend}
      activeTab={activeTab}
      setActiveTabState={setActiveTabState}
      selectedAppSlug={selectedAppSlug}
      setSelectedAppSlug={setSelectedAppSlug}
      previewSheetOpen={previewSheetOpen}
      setPreviewSheetOpen={setPreviewSheetOpen}
    />
  )
}

function OfflineWorkspaceHost(props: ProviderShellProps) {
  const [activeTab, setActiveTabState] = useState<TabId>('chat')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  const backend = useOfflineWorkspaceData(selectedAppSlug)
  return (
    <WorkspaceProviderInner
      {...props}
      backend={backend}
      activeTab={activeTab}
      setActiveTabState={setActiveTabState}
      selectedAppSlug={selectedAppSlug}
      setSelectedAppSlug={setSelectedAppSlug}
      previewSheetOpen={previewSheetOpen}
      setPreviewSheetOpen={setPreviewSheetOpen}
    />
  )
}

class ConvexFallbackBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false }
  static getDerivedStateFromError() {
    return { hasError: true }
  }
  render() {
    if (this.state.hasError) return this.props.fallback
    return this.props.children
  }
}

function AuthAwareWorkspaceHost(props: ProviderShellProps) {
  const { isAuthenticated } = useConvexAuth()
  return isAuthenticated ? <LiveWorkspaceHost {...props} /> : <OfflineWorkspaceHost {...props} />
}

export function WorkspaceProvider(props: ProviderShellProps) {
  if (!canUseLiveConvex()) {
    return <OfflineWorkspaceHost {...props} />
  }
  return (
    <ConvexFallbackBoundary fallback={<OfflineWorkspaceHost {...props} />}>
      <AuthAwareWorkspaceHost {...props} />
    </ConvexFallbackBoundary>
  )
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}

export function useChatMessages(): WorkspaceChatData {
  const ctx = useContext(ChatMessagesContext)
  if (!ctx) throw new Error('useChatMessages must be used inside WorkspaceProvider')
  return ctx
}

export function useChatDraft() {
  const ctx = useContext(ChatDraftContext)
  if (!ctx) throw new Error('useChatDraft must be used inside WorkspaceProvider')
  return ctx
}
