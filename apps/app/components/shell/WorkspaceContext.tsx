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
import { hapticSelection, readStorage, writeStorage } from '../../lib/native'
import type { AppItem, AppPreviewItem, ConnectionsState, PlatformKey, TabId } from '../../lib/types'
import { loadDraftPrompt, readInitialRoute, saveDraftPrompt, syncRouteUrl } from '../../lib/urlSync'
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
  startNewApp: () => void
  plansModalOpen: boolean
  setPlansModalOpen: (open: boolean) => void
  openPlans: () => void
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
  const [plansModalOpen, setPlansModalOpen] = useState(false)
  const [toast, setToast] = useState<ToastNotice | null>(null)
  const [watchedGuides, setWatchedGuides] = useState<string[]>(() => {
    try {
      const raw = readStorage(WATCHED_GUIDES_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  const didInitRef = useRef(false)

  useEffect(() => {
    if (didInitRef.current) return
    didInitRef.current = true
    const initial = readInitialRoute()
    if (initial.tab !== 'chat') {
      setActiveTabState(initial.tab)
      onNavigateTab?.(initial.tab)
    }
    if (initial.appSlug) setSelectedAppSlug(initial.appSlug)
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
      setActiveTabState(tab)
      if (onNavigateTab) {
        onNavigateTab(tab)
      } else {
        syncRouteUrl(tab, tab === 'apps' ? selectedAppSlug : null)
      }
    },
    [onNavigateTab, selectedAppSlug, setActiveTabState],
  )

  const selectApp = useCallback(
    (slug: string | null, openAppsTab = false) => {
      setSelectedAppSlug(slug)
      if (openAppsTab) {
        setActiveTabState('apps')
        if (onNavigateTab) onNavigateTab('apps')
        else syncRouteUrl('apps', slug)
      } else if (!onNavigateTab) {
        syncRouteUrl(effectiveTab, slug)
      }
    },
    [effectiveTab, onNavigateTab, setActiveTabState, setSelectedAppSlug],
  )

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
    chat,
  } = backend

  const userLabel = userLabelProp ?? backendUserLabel ?? null

  const startNewApp = useCallback(() => {
    hapticSelection()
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
          showToast('Build active — tap Send to steer', 'neutral')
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

  const draftValue = useMemo(() => ({ chatDraft, setChatDraft }), [chatDraft, setChatDraft])

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      activeTab: effectiveTab,
      setActiveTab,
      isSplit: Boolean(isSplit),
      selectedAppSlug,
      selectApp,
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
      startNewApp,
      plansModalOpen,
      setPlansModalOpen,
      openPlans,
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
      apps,
      appsLoading,
      chatActive,
      connectProvider,
      connections,
      connectionsLoaded,
      createApp,
      credits,
      deleteApp,
      effectiveTab,
      generateUploadUrl,
      isAuthenticated,
      isDemo,
      isSplit,
      launchPromptInChat,
      markGuideWatched,
      newAppSheetOpen,
      onOpenLogin,
      onOpenSettings,
      openCheckout,
      refreshBalance,
      openPlans,
      openStory,
      plansModalOpen,
      previewSheetOpen,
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
