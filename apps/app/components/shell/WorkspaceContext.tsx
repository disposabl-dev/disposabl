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
  type ErrorInfo,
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
import type { SettingsFocusSection } from '../settings/SettingsView'
import { registerMobileSettingsItem } from '../../lib/mobileSettingsRegistry'
import type {
  AppDeployment,
  AppItem,
  AppPreviewItem,
  AppVisibility,
  ConnectionsState,
  PlatformKey,
  TabId,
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

export type DomainsSheetRequest = {
  app: AppItem
}

export type AppSettingsSheetRequest = {
  app: AppItem
}

export type ShareSheetRequest = {
  app: AppItem
}

function findAppByKey(apps: readonly AppItem[], key: string | null | undefined): AppItem | null {
  if (!key) return null
  const lower = key.toLowerCase()
  return apps.find((a) => a._id === key || a.slug.toLowerCase() === lower) ?? null
}

function appRouteKey(app: AppItem): string {
  return app._id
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

export type WorkspaceActionsValue = {
  setActiveTab: (tab: TabId) => void
  selectApp: (slug: string | null, openAppsTab?: boolean) => void
  openAppSection: (appOrSlug: AppItem | string, section: AppSection) => void
  setDemoWorkspaceOpen: (open: boolean) => void
  focusAppsSearch: () => void
  consumeAppsSearchFocus: () => void
  createApp: (input: {
    name: string
    platforms: PlatformKey[]
    features: Array<'authentication'>
  }) => Promise<string>
  deleteApp: (appId: string) => Promise<void>
  updateAppVisibility: (appId: string, visibility: AppVisibility) => Promise<void>
  resumePreview: (previewId: string) => Promise<void>
  connectProvider: (
    provider: 'github' | 'convex' | 'googleCloud',
  ) => Promise<{ url: string; fallbackUrl?: string } | null>
  openCheckout: (productId: string) => Promise<string | null>
  refreshBalance: () => Promise<void>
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
  closeInstallSheet: () => void
  openDomainsSheet: (req: DomainsSheetRequest) => void
  closeDomainsSheet: () => void
  openAppSettingsSheet: (req: AppSettingsSheetRequest) => void
  closeAppSettingsSheet: () => void
  openShareSheet: (req: ShareSheetRequest) => void
  closeShareSheet: () => void
  openConnectionsModal: (section?: SettingsFocusSection) => void
  closeConnectionsModal: () => void
  setSettingsPageOpen: (open: boolean) => void
  openNearbySheet: (req: NearbySheetRequest) => void
  closeNearbySheet: () => void
  openAppPlatform: (
    app: AppItem,
    target: PlatformKey,
    opts?: { dep?: AppDeployment; isPreview?: boolean; branchLabel?: string },
  ) => void
  showToast: (text: string, tone?: ToastNotice['tone']) => void
}

export type WorkspaceAppsValue = {
  selectedAppSlug: string | null
  appSection: AppSection
  activeApp: AppItem | null
  activeAppPreviews: AppPreviewItem[]
  apps: AppItem[]
  appsLoading: boolean
  isDemo: boolean
  chatActive: boolean
}

export type WorkspaceBillingValue = {
  isAuthenticated: boolean
  authLoading: boolean
  userLabel: string | null
  credits: number | null
  activePlan: string | null
  connections: ConnectionsState
  connectionsLoaded: boolean
}

export type WorkspaceUIValue = {
  activeTab: TabId
  isSplit: boolean
  demoWorkspaceOpen: boolean
  pendingAppsSearchFocus: boolean
  watchedGuides: string[]
  activeStoryId: string | null
  previewSheetOpen: boolean
  newAppSheetOpen: boolean
  webLandingOpen: boolean
  plansModalOpen: boolean
  installSheet: InstallSheetRequest | null
  domainsSheet: DomainsSheetRequest | null
  appSettingsSheet: AppSettingsSheetRequest | null
  shareSheet: ShareSheetRequest | null
  connectionsModal: { open: boolean; section: SettingsFocusSection }
  settingsPageOpen: boolean
  nearbySheet: NearbySheetRequest | null
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
}

export type WorkspaceToastValue = {
  toast: ToastNotice | null
}

export type WorkspaceContextValue = WorkspaceActionsValue &
  WorkspaceAppsValue &
  WorkspaceBillingValue &
  WorkspaceUIValue &
  WorkspaceToastValue

const WorkspaceActionsContext = createContext<WorkspaceActionsValue | null>(null)
const WorkspaceAppsContext = createContext<WorkspaceAppsValue | null>(null)
const WorkspaceBillingContext = createContext<WorkspaceBillingValue | null>(null)
const WorkspaceUIContext = createContext<WorkspaceUIValue | null>(null)
const WorkspaceToastContext = createContext<WorkspaceToastValue | null>(null)
const ChatMessagesContext = createContext<WorkspaceChatData | null>(null)
const ChatDraftContext = createContext<{
  chatDraft: string
  setChatDraft: (next: string | ((prev: string) => string)) => void
} | null>(null)

type ProviderShellProps = {
  children: ReactNode
  actions?: ReactNode
  signedIn?: boolean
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
  authLoading = false,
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
  authLoading?: boolean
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
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  const [domainsSheet, setDomainsSheet] = useState<DomainsSheetRequest | null>(null)
  const [appSettingsSheet, setAppSettingsSheet] = useState<AppSettingsSheetRequest | null>(null)
  const [shareSheet, setShareSheet] = useState<ShareSheetRequest | null>(null)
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
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const showToast = useCallback((text: string, tone: ToastNotice['tone'] = 'neutral') => {
    const id = Date.now()
    setToast({ id, text, tone })
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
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
    (slugOrId: string | null, openAppsTab = false) => {
      const resolvedKey = slugOrId ? (findAppByKey(backend.apps, slugOrId)?._id ?? slugOrId) : null
      setSettingsPageOpen(false)
      setWebLandingOpen(false)
      setSelectedAppSlug(resolvedKey)
      if (!resolvedKey) {
        setAppSection('details')
      }
      if (openAppsTab) {
        const nextSection: AppSection = 'details'
        setAppSection(nextSection)
        setActiveTabState('apps')
        if (onNavigateTab) onNavigateTab('apps')
        queueMicrotask(() => syncRouteUrl('apps', resolvedKey, nextSection))
      } else {
        queueMicrotask(() => syncRouteUrl(effectiveTab, resolvedKey, appSection))
      }
    },
    [appSection, backend.apps, effectiveTab, onNavigateTab, setActiveTabState, setSelectedAppSlug],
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
    updateAppVisibility,
    resumePreview,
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
    chat,
  } = backend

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
    const found = findAppByKey(apps, selectedAppSlug)
    if (found) return found
    return apps[0] ?? null
  }, [apps, selectedAppSlug])

  const openAppSection = useCallback(
    (appOrSlug: AppItem | string, section: AppSection) => {
      const targetApp = typeof appOrSlug === 'string' ? findAppByKey(apps, appOrSlug) : appOrSlug
      const routeKey = targetApp
        ? appRouteKey(targetApp)
        : typeof appOrSlug === 'string'
          ? appOrSlug
          : null
      if (!routeKey) return
      const isOwner = (targetApp?.access ?? 'owner') === 'owner'
      const allowedSection: AppSection = !isOwner ? 'details' : section
      setSettingsPageOpen(false)
      setWebLandingOpen(false)
      setAppSettingsSheet(null)
      setShareSheet(null)
      setInstallSheet(null)
      setDomainsSheet(null)
      setSelectedAppSlug(routeKey)
      setAppSection(allowedSection)
      if (!isSplit) {
        setActiveTabState('apps')
        if (onNavigateTab) onNavigateTab('apps')
      }
      queueMicrotask(() => syncRouteUrl('apps', routeKey, allowedSection))
    },
    [apps, isSplit, onNavigateTab, setActiveTabState, setSelectedAppSlug],
  )

  const closeInstallSheet = useCallback(() => setInstallSheet(null), [])
  const openAppSettingsSheet = useCallback(
    (req: AppSettingsSheetRequest) => {
      openAppSection(req.app, 'settings')
    },
    [openAppSection],
  )
  useEffect(() => {
    return subscribeRoutePop((route) => {
      if (route.appSlug) {
        const match = findAppByKey(apps, route.appSlug)
        if (match) {
          const isOwner = (match.access ?? 'owner') === 'owner'
          const safeSection: AppSection = !isOwner ? 'details' : route.appSection
          setSelectedAppSlug(appRouteKey(match))
          setActiveTabState('apps')
          setAppSection(safeSection)
          return
        }
      }
      setAppSection('details')
      if (route.hasExplicitTab) setActiveTabState(route.tab)
      if (route.appSlug) setSelectedAppSlug(route.appSlug)
      else if (route.tab === 'apps') setSelectedAppSlug(null)
    })
  }, [apps, setActiveTabState, setSelectedAppSlug])
  const closeDomainsSheet = useCallback(() => setDomainsSheet(null), [])
  const closeAppSettingsSheet = useCallback(() => setAppSettingsSheet(null), [])
  const closeShareSheet = useCallback(() => setShareSheet(null), [])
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
          } else {
            showToast('Store listing not available yet')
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
    const match = findAppByKey(apps, pendingAppRoute.slug)
    if (!match) return
    setPendingAppRoute(null)
    const isOwner = (match.access ?? 'owner') === 'owner'
    const safeSection: AppSection = !isOwner ? 'details' : pendingAppRoute.section
    setSelectedAppSlug(appRouteKey(match))
    setAppSection(safeSection)
  }, [apps, pendingAppRoute, setSelectedAppSlug])

  useEffect(() => {
    if (!pendingInstallTarget || !apps.length) return
    const match = findAppByKey(apps, pendingInstallTarget.slug)
    if (!match) return
    const target = pendingInstallTarget.target
    setPendingInstallTarget(null)
    if (runtimePlatform !== 'ios' && runtimePlatform !== 'android') {
      const dep = findPlatformDeployment(match.deployments, target)
      setInstallSheet({ app: match, platform: target, downloadUrl: dep?.url })
      syncRouteUrl('apps', appRouteKey(match))
    }
  }, [apps, pendingInstallTarget])

  // Keep a synchronously-updated ref of all action implementations so
  // WorkspaceActionsContext exposes stable identities that never re-render
  // action-only consumers.
  const latestActionsRef = useRef<WorkspaceActionsValue>(null!)
  latestActionsRef.current = {
    setActiveTab,
    selectApp,
    openAppSection,
    setDemoWorkspaceOpen,
    focusAppsSearch,
    consumeAppsSearchFocus,
    createApp,
    deleteApp,
    updateAppVisibility,
    resumePreview,
    connectProvider,
    openCheckout,
    refreshBalance,
    sendChatMessage,
    stopChatMessage,
    reportContent,
    generateUploadUrl,
    setChatDraft,
    launchPromptInChat,
    markGuideWatched,
    openStory,
    setPreviewSheetOpen,
    setNewAppSheetOpen,
    setWebLandingOpen,
    startNewApp,
    setPlansModalOpen,
    openPlans,
    openInstallSheet: setInstallSheet,
    closeInstallSheet,
    openDomainsSheet: setDomainsSheet,
    closeDomainsSheet,
    openAppSettingsSheet,
    closeAppSettingsSheet,
    openShareSheet: setShareSheet,
    closeShareSheet,
    openConnectionsModal,
    closeConnectionsModal,
    setSettingsPageOpen,
    openNearbySheet: setNearbySheet,
    closeNearbySheet,
    openAppPlatform,
    showToast,
  }

  const stableActions = useMemo<WorkspaceActionsValue>(
    () => ({
      setActiveTab: (tab) => latestActionsRef.current.setActiveTab(tab),
      selectApp: (slug, openAppsTab) => latestActionsRef.current.selectApp(slug, openAppsTab),
      openAppSection: (appOrSlug, section) =>
        latestActionsRef.current.openAppSection(appOrSlug, section),
      setDemoWorkspaceOpen: (open) => latestActionsRef.current.setDemoWorkspaceOpen(open),
      focusAppsSearch: () => latestActionsRef.current.focusAppsSearch(),
      consumeAppsSearchFocus: () => latestActionsRef.current.consumeAppsSearchFocus(),
      createApp: (input) => latestActionsRef.current.createApp(input),
      deleteApp: (appId) => latestActionsRef.current.deleteApp(appId),
      updateAppVisibility: (appId, visibility) =>
        latestActionsRef.current.updateAppVisibility(appId, visibility),
      resumePreview: (previewId) => latestActionsRef.current.resumePreview(previewId),
      connectProvider: (provider) => latestActionsRef.current.connectProvider(provider),
      openCheckout: (productId) => latestActionsRef.current.openCheckout(productId),
      refreshBalance: () => latestActionsRef.current.refreshBalance(),
      sendChatMessage: (text, attachments) =>
        latestActionsRef.current.sendChatMessage(text, attachments),
      stopChatMessage: () => latestActionsRef.current.stopChatMessage(),
      reportContent: (messageId, excerpt) =>
        latestActionsRef.current.reportContent(messageId, excerpt),
      generateUploadUrl: (contentType) => latestActionsRef.current.generateUploadUrl(contentType),
      setChatDraft: (next) => latestActionsRef.current.setChatDraft(next),
      launchPromptInChat: (prompt, options) =>
        latestActionsRef.current.launchPromptInChat(prompt, options),
      markGuideWatched: (id) => latestActionsRef.current.markGuideWatched(id),
      openStory: (id) => latestActionsRef.current.openStory(id),
      setPreviewSheetOpen: (open) => latestActionsRef.current.setPreviewSheetOpen(open),
      setNewAppSheetOpen: (open) => latestActionsRef.current.setNewAppSheetOpen(open),
      setWebLandingOpen: (open) => latestActionsRef.current.setWebLandingOpen(open),
      startNewApp: () => latestActionsRef.current.startNewApp(),
      setPlansModalOpen: (open) => latestActionsRef.current.setPlansModalOpen(open),
      openPlans: () => latestActionsRef.current.openPlans(),
      openInstallSheet: (req) => latestActionsRef.current.openInstallSheet(req),
      closeInstallSheet: () => latestActionsRef.current.closeInstallSheet(),
      openDomainsSheet: (req) => latestActionsRef.current.openDomainsSheet(req),
      closeDomainsSheet: () => latestActionsRef.current.closeDomainsSheet(),
      openAppSettingsSheet: (req) => latestActionsRef.current.openAppSettingsSheet(req),
      closeAppSettingsSheet: () => latestActionsRef.current.closeAppSettingsSheet(),
      openShareSheet: (req) => latestActionsRef.current.openShareSheet(req),
      closeShareSheet: () => latestActionsRef.current.closeShareSheet(),
      openConnectionsModal: (section) => latestActionsRef.current.openConnectionsModal(section),
      closeConnectionsModal: () => latestActionsRef.current.closeConnectionsModal(),
      setSettingsPageOpen: (open) => latestActionsRef.current.setSettingsPageOpen(open),
      openNearbySheet: (req) => latestActionsRef.current.openNearbySheet(req),
      closeNearbySheet: () => latestActionsRef.current.closeNearbySheet(),
      openAppPlatform: (app, target, opts) =>
        latestActionsRef.current.openAppPlatform(app, target, opts),
      showToast: (text, tone) => latestActionsRef.current.showToast(text, tone),
    }),
    [],
  )

  const appsValue = useMemo<WorkspaceAppsValue>(
    () => ({
      selectedAppSlug,
      appSection,
      activeApp,
      activeAppPreviews,
      apps,
      appsLoading,
      isDemo,
      chatActive,
    }),
    [
      selectedAppSlug,
      appSection,
      activeApp,
      activeAppPreviews,
      apps,
      appsLoading,
      isDemo,
      chatActive,
    ],
  )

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

  const uiValue = useMemo<WorkspaceUIValue>(
    () => ({
      activeTab: effectiveTab,
      isSplit: Boolean(isSplit),
      demoWorkspaceOpen,
      pendingAppsSearchFocus,
      watchedGuides,
      activeStoryId,
      previewSheetOpen,
      newAppSheetOpen,
      webLandingOpen,
      plansModalOpen,
      installSheet,
      domainsSheet,
      appSettingsSheet,
      shareSheet,
      connectionsModal,
      settingsPageOpen,
      nearbySheet,
      actions,
      onOpenSettings,
      onOpenLogin,
    }),
    [
      effectiveTab,
      isSplit,
      demoWorkspaceOpen,
      pendingAppsSearchFocus,
      watchedGuides,
      activeStoryId,
      previewSheetOpen,
      newAppSheetOpen,
      webLandingOpen,
      plansModalOpen,
      installSheet,
      domainsSheet,
      appSettingsSheet,
      shareSheet,
      connectionsModal,
      settingsPageOpen,
      nearbySheet,
      actions,
      onOpenSettings,
      onOpenLogin,
    ],
  )

  const toastValue = useMemo<WorkspaceToastValue>(() => ({ toast }), [toast])
  const draftValue = useMemo(() => ({ chatDraft, setChatDraft }), [chatDraft, setChatDraft])

  return (
    <WorkspaceActionsContext.Provider value={stableActions}>
      <WorkspaceAppsContext.Provider value={appsValue}>
        <WorkspaceBillingContext.Provider value={billingValue}>
          <WorkspaceUIContext.Provider value={uiValue}>
            <WorkspaceToastContext.Provider value={toastValue}>
              <ChatMessagesContext.Provider value={chat}>
                <ChatDraftContext.Provider value={draftValue}>{children}</ChatDraftContext.Provider>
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
  const [activeTab, setActiveTabState] = useState<TabId>('chat')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  const backend = useLiveWorkspaceData(selectedAppSlug, {
    chatVisible: (props.routeTab ?? activeTab) === 'chat' || Boolean(props.isSplit),
    previewsVisible:
      (props.routeTab ?? activeTab) === 'apps' || Boolean(props.isSplit) || previewSheetOpen,
    authReady: liveAuthenticated,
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

function OfflineWorkspaceHost({
  authLoading = false,
  ...props
}: ProviderShellProps & { authLoading?: boolean }) {
  const [activeTab, setActiveTabState] = useState<TabId>('chat')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  const backend = useOfflineWorkspaceData(selectedAppSlug, {
    onRequireLogin: props.onOpenLogin,
  })
  return (
    <WorkspaceProviderInner
      {...props}
      authLoading={authLoading}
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
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false })
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            flex: 1,
            minHeight: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            padding: 24,
            backgroundColor: 'var(--ds-bg)',
            color: 'var(--ds-ink)',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 600 }}>Couldn’t load your workspace</div>
          <button
            type="button"
            className="ds-btn ds-primary-pill"
            onClick={() => this.setState({ hasError: false })}
            style={{ minHeight: 44, padding: '0 20px' }}
          >
            Try again
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

function AuthAwareWorkspaceHost(props: ProviderShellProps) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [wasLive, setWasLive] = useState(() => isAuthenticated || Boolean(props.signedIn))

  useEffect(() => {
    if (isAuthenticated || props.signedIn) setWasLive(true)
    else if (!isLoading) setWasLive(false)
  }, [isAuthenticated, isLoading, props.signedIn])

  // Never downgrade a signed-in user to OfflineWorkspaceHost during token refresh,
  // OAuth return, or WebSocket reconnect (especially on Android mobile).
  if (isAuthenticated || props.signedIn || (isLoading && wasLive)) {
    return <LiveWorkspaceHost {...props} liveAuthenticated={isAuthenticated} />
  }

  // OfflineWorkspaceHost is completely empty (no dummy data) and renders the
  // public web LandingPage immediately without blocking on auth WebSocket startup.
  return <OfflineWorkspaceHost {...props} authLoading={isLoading} />
}

export function WorkspaceProvider(props: ProviderShellProps) {
  if (!canUseLiveConvex()) {
    return <OfflineWorkspaceHost {...props} />
  }
  return (
    <WorkspaceErrorBoundary resetKey={props.signedIn ? 'signed-in' : 'signed-out'}>
      <AuthAwareWorkspaceHost {...props} />
    </WorkspaceErrorBoundary>
  )
}

export function useWorkspaceActions(): WorkspaceActionsValue {
  const ctx = useContext(WorkspaceActionsContext)
  if (!ctx) throw new Error('useWorkspaceActions must be used inside WorkspaceProvider')
  return ctx
}

export function useWorkspaceApps(): WorkspaceAppsValue {
  const ctx = useContext(WorkspaceAppsContext)
  if (!ctx) throw new Error('useWorkspaceApps must be used inside WorkspaceProvider')
  return ctx
}

export function useWorkspaceBilling(): WorkspaceBillingValue {
  const ctx = useContext(WorkspaceBillingContext)
  if (!ctx) throw new Error('useWorkspaceBilling must be used inside WorkspaceProvider')
  return ctx
}

export function useWorkspaceUI(): WorkspaceUIValue {
  const ctx = useContext(WorkspaceUIContext)
  if (!ctx) throw new Error('useWorkspaceUI must be used inside WorkspaceProvider')
  return ctx
}

export function useWorkspaceToast(): WorkspaceToastValue {
  const ctx = useContext(WorkspaceToastContext)
  if (!ctx) throw new Error('useWorkspaceToast must be used inside WorkspaceProvider')
  return ctx
}

export function useWorkspace(): WorkspaceContextValue {
  const actions = useWorkspaceActions()
  const apps = useWorkspaceApps()
  const billing = useWorkspaceBilling()
  const ui = useWorkspaceUI()
  const { toast } = useWorkspaceToast()
  return useMemo<WorkspaceContextValue>(
    () => ({
      ...actions,
      ...apps,
      ...billing,
      ...ui,
      toast,
    }),
    [actions, apps, billing, ui, toast],
  )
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
