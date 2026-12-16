import { One } from 'one'
import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  // Chat (single big persistent chat, 5-by-5 pagination)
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
  chatDraft: string
  setChatDraft: (next: string | ((prev: string) => string)) => void
  launchPromptInChat: (prompt: string, options?: { autoSend?: boolean }) => void
  // Guides
  watchedGuides: string[]
  markGuideWatched: (id: string) => void
  activeStoryId: string | null
  openStory: (id: string | null) => void
  // Mobile Preview Sheet (single-screen fallback for Duo Split)
  previewSheetOpen: boolean
  setPreviewSheetOpen: (open: boolean) => void
  // New App modal trigger
  newAppOpen: boolean
  setNewAppOpen: (open: boolean) => void
  // Kit hooks (Settings / Login / Desktop actions)
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
  // Lightweight cross-platform toast
  toast: ToastNotice | null
  showToast: (text: string, tone?: ToastNotice['tone']) => void
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

type ProviderShellProps = {
  children: ReactNode
  actions?: ReactNode
  onOpenSettings?: () => void
  onOpenLogin?: () => void
}

function WorkspaceProviderInner({
  backend,
  activeTab,
  setActiveTabState,
  selectedAppSlug,
  setSelectedAppSlug,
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
}) {
  const [chatDraft, setChatDraftState] = useState<string>('')
  const [activeStoryId, setActiveStoryId] = useState<string | null>(null)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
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
      saveDraftPrompt(value)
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

  const value: WorkspaceContextValue = {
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
    chatDraft,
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
  }

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

function LiveWorkspaceHost(props: ProviderShellProps) {
  const [activeTab, setActiveTabState] = useState<TabId>('home')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const backend = useLiveWorkspaceData(selectedAppSlug)
  return (
    <WorkspaceProviderInner
      {...props}
      backend={backend}
      activeTab={activeTab}
      setActiveTabState={setActiveTabState}
      selectedAppSlug={selectedAppSlug}
      setSelectedAppSlug={setSelectedAppSlug}
    />
  )
}

function OfflineWorkspaceHost(props: ProviderShellProps) {
  const [activeTab, setActiveTabState] = useState<TabId>('home')
  const [selectedAppSlug, setSelectedAppSlug] = useState<string | null>(null)
  const backend = useOfflineWorkspaceData(selectedAppSlug)
  return (
    <WorkspaceProviderInner
      {...props}
      backend={backend}
      activeTab={activeTab}
      setActiveTabState={setActiveTabState}
      selectedAppSlug={selectedAppSlug}
      setSelectedAppSlug={setSelectedAppSlug}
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
