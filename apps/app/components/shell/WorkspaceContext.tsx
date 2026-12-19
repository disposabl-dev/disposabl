import { One } from 'one'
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
import type {
  AppItem,
  AppPreviewItem,
  ChatMessageItem,
  ConnectionsState,
  PlatformKey,
  TabId,
} from '../../lib/types'
import { loadDraftPrompt, readInitialRoute, saveDraftPrompt, syncRouteUrl } from '../../lib/urlSync'
import {
  canUseLiveConvex,
  useLiveWorkspaceData,
  useOfflineWorkspaceData,
  type SendAttachmentInput,
  type WorkspaceBackendData,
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
  selectedAppSlug: string | null
  selectApp: (slug: string | null, openAppsTab?: boolean) => void
  activeApp: AppItem | null
  activeAppPreviews: AppPreviewItem[]
  apps: AppItem[]
  appsLoading: boolean
  isDemo: boolean
  isAuthenticated: boolean
  createApp: (input: {
    name: string
    platforms: PlatformKey[]
    features: Array<'authentication'>
  }) => Promise<string>
  deleteApp: (appId: string) => Promise<void>
  connections: ConnectionsState
  connectProvider: (
    provider: 'github' | 'convex',
  ) => Promise<{ url: string; fallbackUrl?: string } | null>
  messages: ChatMessageItem[]
  hasMoreMessages: boolean
  remainingEarlierCount: number
  loadingEarlier: boolean
  loadEarlierMessages: () => void
  chatActive: boolean
  chatLoading: boolean
  sendChatMessage: (
    text: string,
    attachments?: SendAttachmentInput[],
  ) => Promise<{ steered: boolean } | undefined>
  stopChatMessage: () => Promise<void>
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
  newAppOpen: boolean
  setNewAppOpen: (open: boolean) => void
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  toast: ToastNotice | null
  showToast: (text: string, tone?: ToastNotice['tone']) => void
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)
const ChatDraftContext = createContext<{
  chatDraft: string
  setChatDraft: (next: string | ((prev: string) => string)) => void
} | null>(null)

type ProviderShellProps = {
  children: ReactNode
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  isSplit?: boolean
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
  onOpenSettings,
  onOpenLogin,
}: ProviderShellProps & {
  backend: WorkspaceBackendData
  activeTab: TabId
  setActiveTabState: (tab: TabId) => void
  selectedAppSlug: string | null
  setSelectedAppSlug: (slug: string | null) => void
  previewSheetOpen: boolean
  setPreviewSheetOpen: (open: boolean) => void
}) {
  const [chatDraft, setChatDraftState] = useState<string>('')
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null)
  const [newAppOpen, setNewAppOpen] = useState(false)
  const [toast, setToast] = useState<ToastNotice | null>(null)
  const [watchedGuides, setWatchedGuides] = useState<string[]>(() => {
    try {
      const raw = One.Storage.getItem(WATCHED_GUIDES_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  // Hydrate initial Web URL params & saved draft after mount (SSR/SSG safe)
  useEffect(() => {
    const initial = readInitialRoute()
    if (initial.tab !== 'home') setActiveTabState(initial.tab)
    if (initial.appSlug) setSelectedAppSlug(initial.appSlug)
    const saved = loadDraftPrompt()
    if (saved) setChatDraftState(saved)
    return () => {
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current)
    }
  }, [setActiveTabState, setSelectedAppSlug])

  const showToast = useCallback((text: string, tone: ToastNotice['tone'] = 'neutral') => {
    const id = Date.now()
    setToast({ id, text, tone })
    setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr))
    }, 2400)
  }, [])

  const setActiveTab = useCallback(
    (tab: TabId) => {
      setActiveTabState(tab)
      syncRouteUrl(tab, tab === 'apps' ? selectedAppSlug : null)
    },
    [selectedAppSlug, setActiveTabState],
  )

  const selectApp = useCallback(
    (slug: string | null, openAppsTab = false) => {
      setSelectedAppSlug(slug)
      if (openAppsTab) {
        setActiveTabState('apps')
        syncRouteUrl('apps', slug)
      } else {
        syncRouteUrl(activeTab, slug)
      }
    },
    [activeTab, setActiveTabState, setSelectedAppSlug],
  )

  const setChatDraft = useCallback((next: string | ((prev: string) => string)) => {
    setChatDraftState((prev) => {
      const value = typeof next === 'function' ? next(prev) : next
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current)
      draftSaveTimerRef.current = setTimeout(() => saveDraftPrompt(value), 250)
      return value
    })
  }, [])

  const launchPromptInChat = useCallback(
    (prompt: string, options?: { autoSend?: boolean }) => {
      const clean = prompt.trim()
      if (!clean) return
      setActiveTabState('chat')
      syncRouteUrl('chat', selectedAppSlug)
      if (options?.autoSend && !backend.chatActive) {
        setChatDraft('')
        void backend.sendChatMessage(clean)
      } else {
        setChatDraft(clean)
        if (backend.chatActive) {
          showToast('Build active — tap Send to steer', 'neutral')
        }
      }
    },
    [backend, selectedAppSlug, setActiveTabState, setChatDraft, showToast],
  )

  const markGuideWatched = useCallback((id: string) => {
    setWatchedGuides((prev) => {
      if (prev.includes(id)) return prev
      const next = [...prev, id]
      try {
        One.Storage.setItem(WATCHED_GUIDES_KEY, JSON.stringify(next))
      } catch {
        // Ignore storage errors.
      }
      return next
    })
  }, [])

  const activeApp = useMemo(() => {
    if (selectedAppSlug) {
      const found = backend.apps.find((a) => a.slug === selectedAppSlug)
      if (found) return found
    }
    return backend.apps[0] ?? null
  }, [backend.apps, selectedAppSlug])

  const draftValue = useMemo(() => ({ chatDraft, setChatDraft }), [chatDraft, setChatDraft])

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      activeTab,
      setActiveTab,
      selectedAppSlug,
      selectApp,
      activeApp,
      activeAppPreviews: backend.activeAppPreviews,
      apps: backend.apps,
      appsLoading: backend.appsLoading,
      isDemo: backend.isDemo,
      isAuthenticated: backend.isAuthenticated,
      createApp: backend.createApp,
      deleteApp: backend.deleteApp,
      connections: backend.connections,
      connectProvider: backend.connectProvider,
      messages: backend.messages,
      hasMoreMessages: backend.hasMoreMessages,
      remainingEarlierCount: backend.remainingEarlierCount,
      loadingEarlier: backend.loadingEarlier,
      loadEarlierMessages: backend.loadEarlierMessages,
      chatActive: backend.chatActive,
      chatLoading: backend.chatLoading,
      sendChatMessage: backend.sendChatMessage,
      stopChatMessage: backend.stopChatMessage,
      generateUploadUrl: backend.generateUploadUrl,
      setChatDraft,
      launchPromptInChat,
      watchedGuides,
      markGuideWatched,
      activeStoryId,
      openStory: setActiveStoryId,
      previewSheetOpen,
      setPreviewSheetOpen,
      newAppOpen,
      setNewAppOpen,
      actions,
      onOpenSettings,
      onOpenLogin,
      toast,
      showToast,
    }),
    [
      actions,
      activeApp,
      activeStoryId,
      activeTab,
      backend,
      launchPromptInChat,
      markGuideWatched,
      newAppOpen,
      onOpenLogin,
      onOpenSettings,
      previewSheetOpen,
      selectApp,
      selectedAppSlug,
      setActiveTab,
      setChatDraft,
      setPreviewSheetOpen,
      showToast,
      toast,
      watchedGuides,
    ],
  )

  return (
    <WorkspaceContext.Provider value={value}>
      <ChatDraftContext.Provider value={draftValue}>{children}</ChatDraftContext.Provider>
    </WorkspaceContext.Provider>
  )
}

function LiveWorkspaceHost(props: ProviderShellProps) {
  const [activeTab, setActiveTabState] = useState<TabId>('home')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  const backend = useLiveWorkspaceData(selectedAppSlug, {
    chatVisible: activeTab === 'chat' || Boolean(props.isSplit),
    previewsVisible: activeTab === 'apps' || Boolean(props.isSplit) || previewSheetOpen,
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
  const [activeTab, setActiveTabState] = useState<TabId>('home')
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

export function WorkspaceProvider(props: ProviderShellProps) {
  if (!canUseLiveConvex()) {
    return <OfflineWorkspaceHost {...props} />
  }
  return (
    <ConvexFallbackBoundary fallback={<OfflineWorkspaceHost {...props} />}>
      <LiveWorkspaceHost {...props} />
    </ConvexFallbackBoundary>
  )
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}

export function useChatDraft() {
  const ctx = useContext(ChatDraftContext)
  if (!ctx) throw new Error('useChatDraft must be used inside WorkspaceProvider')
  return ctx
}
