import { useAction, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../packages/backend/convex/_generated/dataModel'
import { isEmbeddedFrame } from './urlSync'
import type {
  AppItem,
  AppPreviewItem,
  ChatMessageItem,
  ConnectionsState,
  PlatformKey,
} from './types'

const NOW = 1_765_800_000_000

export const SAMPLE_APPS: AppItem[] = [
  {
    _id: 'sample_snowglobe',
    name: 'SnowGlobe 3D',
    slug: 'snowglobe-3d',
    platforms: ['web', 'ios', 'android', 'macos', 'mcp', 'api'],
    features: ['authentication'],
    githubOwner: 'disposabl',
    githubRepoName: 'snowglobe-3d',
    _creationTime: NOW - 86_400_000 * 4,
    activePreviewCount: 2,
    lastActivityAt: NOW - 120_000,
    deployments: [
      {
        _id: 'dep_sg_web',
        platform: 'web',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: '8f4c12a',
        url: 'https://snowglobe-3d.disposabl.dev',
        updatedAt: NOW - 120_000,
      },
      {
        _id: 'dep_sg_ios',
        platform: 'ios',
        environment: 'production',
        status: 'success',
        type: 'ota',
        commitSha: '8f4c12a',
        url: 'https://snowglobe-3d.disposabl.dev/download?file=ios-latest',
        updatedAt: NOW - 180_000,
      },
      {
        _id: 'dep_sg_and',
        platform: 'android',
        environment: 'production',
        status: 'building',
        type: 'ota',
        commitSha: '8f4c12a',
        url: 'https://snowglobe-3d.disposabl.dev/download?file=android-latest',
        updatedAt: NOW - 90_000,
      },
      {
        _id: 'dep_sg_mac',
        platform: 'macos',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: '7e2109b',
        url: 'https://snowglobe-3d.disposabl.dev/download?file=macos-latest',
        updatedAt: NOW - 3_600_000,
      },
    ],
  },
  {
    _id: 'sample_neon_drift',
    name: 'Neon Drift',
    slug: 'neon-drift',
    platforms: ['web', 'ios', 'android'],
    features: [],
    githubOwner: 'disposabl',
    githubRepoName: 'neon-drift',
    _creationTime: NOW - 86_400_000 * 9,
    activePreviewCount: 1,
    lastActivityAt: NOW - 3_900_000,
    deployments: [
      {
        _id: 'dep_nd_web',
        platform: 'web',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: 'a12e44c',
        url: 'https://neon-drift.disposabl.dev',
        updatedAt: NOW - 3_900_000,
      },
      {
        _id: 'dep_nd_ios',
        platform: 'ios',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: 'a12e44c',
        url: 'https://neon-drift.disposabl.dev/download?file=ios-nd',
        updatedAt: NOW - 4_200_000,
      },
    ],
  },
  {
    _id: 'sample_inbox_zero',
    name: 'Inbox Zero',
    slug: 'inbox-zero',
    platforms: ['web', 'macos', 'cli', 'mcp', 'claude-plugin'],
    features: ['authentication'],
    githubOwner: 'disposabl',
    githubRepoName: 'inbox-zero',
    _creationTime: NOW - 86_400_000 * 14,
    activePreviewCount: 0,
    lastActivityAt: NOW - 86_400_000,
    deployments: [
      {
        _id: 'dep_iz_web',
        platform: 'web',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: '4d91a0e',
        url: 'https://inbox-zero.disposabl.dev',
        updatedAt: NOW - 86_400_000,
      },
      {
        _id: 'dep_iz_mac',
        platform: 'macos',
        environment: 'production',
        status: 'success',
        type: 'native',
        commitSha: '4d91a0e',
        url: 'https://inbox-zero.disposabl.dev/download?file=mac-iz',
        updatedAt: NOW - 86_400_000,
      },
    ],
  },
]

export type WorkspaceOfflineReason = 'unauthenticated' | 'offline'

export class WorkspaceOfflineError extends Error {
  readonly reason: WorkspaceOfflineReason
  constructor(reason: WorkspaceOfflineReason) {
    super(
      reason === 'unauthenticated'
        ? 'Sign in to send messages.'
        : 'Connect to Disposabl to send messages.',
    )
    this.name = 'WorkspaceOfflineError'
    this.reason = reason
  }
}

export type SendAttachmentInput = {
  fileId: string
  storageId?: string
  filename?: string
  previewUrl?: string
  kind?: 'image' | 'video' | 'file'
}

export type WorkspaceChatData = {
  messages: ChatMessageItem[]
  hasMoreMessages: boolean
  remainingEarlierCount: number
  loadingEarlier: boolean
  loadEarlierMessages: () => void
  chatLoading: boolean
}

export type WorkspaceBackendData = {
  isAuthenticated: boolean
  isDemo: boolean
  userLabel: string | null
  apps: AppItem[]
  appsLoading: boolean
  createApp: (input: {
    name: string
    platforms: PlatformKey[]
    features: Array<'authentication'>
  }) => Promise<string>
  deleteApp: (appId: string) => Promise<void>
  activeAppPreviews: AppPreviewItem[]
  connections: ConnectionsState
  connectionsLoaded: boolean
  connectProvider: (
    provider: 'github' | 'convex',
  ) => Promise<{ url: string; fallbackUrl?: string } | null>
  openCheckout: (productId: string) => Promise<string | null>
  refreshBalance: () => Promise<void>
  chatActive: boolean
  credits: number | null
  activePlan: string | null
  sendChatMessage: (
    text: string,
    attachments?: SendAttachmentInput[],
  ) => Promise<{ steered: boolean }>
  stopChatMessage: () => Promise<void>
  reportContent: (messageId: string, excerpt: string) => Promise<void>
  generateUploadUrl: (contentType?: string) => Promise<{
    fileId: string
    url: string
    method: 'PUT' | 'POST'
    contentType: string
  } | null>
  chat: WorkspaceChatData
}

const summarizeToolInput = (input: unknown): string => {
  const r = input && typeof input === 'object' ? (input as Record<string, unknown>) : null
  const c = r
    ? (r.command ??
      r.cmd ??
      r.script ??
      r.path ??
      r.query ??
      r.task ??
      r.brief ??
      r.summary ??
      r.name ??
      '')
    : ''
  return typeof c === 'string' ? c.trim().slice(0, 120) : ''
}

type StreamAccum = {
  streamId: string
  order: number
  stepOrder: number
  cursor: number
  createdAt: number
  text: string
  tools: Map<string, { name: string; command: string; state: string; exitCode?: number }>
}

function applyStreamParts(acc: StreamAccum, parts: unknown[]) {
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    if (p.type === 'text-delta' && typeof p.delta === 'string') {
      acc.text += p.delta
    } else if (p.type === 'tool-input-available' && typeof p.toolCallId === 'string') {
      acc.tools.set(p.toolCallId, {
        name: typeof p.toolName === 'string' ? p.toolName : 'tool',
        command: summarizeToolInput(p.input),
        state: 'input-available',
      })
    } else if (p.type === 'tool-output-available' && typeof p.toolCallId === 'string') {
      const existing = acc.tools.get(p.toolCallId)
      const out = p.output
      const exitCode =
        out &&
        typeof out === 'object' &&
        typeof (out as { exitCode?: unknown }).exitCode === 'number'
          ? (out as { exitCode: number }).exitCode
          : undefined
      if (existing) {
        existing.state = 'output-available'
        if (exitCode !== undefined) existing.exitCode = exitCode
      } else {
        acc.tools.set(p.toolCallId, {
          name: 'tool',
          command: '',
          state: 'output-available',
          ...(exitCode !== undefined && { exitCode }),
        })
      }
    }
  }
}

export function canUseLiveConvex(): boolean {
  if (!process.env.VITE_CONVEX_URL) return false
  if (isEmbeddedFrame()) return false
  return true
}

export const EMPTY_CONNECTIONS: ConnectionsState = {
  github: null,
  convex: null,
  apple: false,
  play: false,
  appleAuth: false,
  googleAuth: false,
}

export const EMPTY_CHAT_DATA: WorkspaceChatData = {
  messages: [],
  hasMoreMessages: false,
  remainingEarlierCount: 0,
  loadingEarlier: false,
  loadEarlierMessages: () => {},
  chatLoading: false,
}

export function createOfflineWorkspaceActions(options?: {
  reason?: WorkspaceOfflineReason
  onRequireLogin?: () => void
}) {
  const reason: WorkspaceOfflineReason = options?.reason ?? 'unauthenticated'
  const fail = async (): Promise<never> => {
    if (reason === 'unauthenticated') options?.onRequireLogin?.()
    throw new WorkspaceOfflineError(reason)
  }
  return {
    createApp: fail,
    deleteApp: fail,
    sendChatMessage: fail,
  }
}

/**
 * Offline / unauthenticated workspace hook (calls ZERO convex/react hooks — 100% safe without ConvexProvider).
 * Always starts empty with zero dummy apps, zero dummy chat messages, and zero fake queued replies.
 */
export function useOfflineWorkspaceData(
  _selectedAppSlug: string | null,
  options?: { reason?: WorkspaceOfflineReason; onRequireLogin?: () => void },
): WorkspaceBackendData {
  const reason = options?.reason ?? (canUseLiveConvex() ? 'unauthenticated' : 'offline')
  const onRequireLogin = options?.onRequireLogin

  const connectProvider = useCallback(async () => null, [])
  const openCheckout = useCallback(async () => null, [])
  const refreshBalance = useCallback(async () => {}, [])
  const stopChatMessage = useCallback(async () => {}, [])
  const reportContent = useCallback(async () => {}, [])
  const generateUploadUrl = useCallback(async () => null, [])

  const actions = useMemo(
    () => createOfflineWorkspaceActions({ reason, onRequireLogin }),
    [onRequireLogin, reason],
  )

  return useMemo(
    () => ({
      isAuthenticated: false,
      isDemo: true,
      userLabel: null,
      apps: [],
      appsLoading: false,
      createApp: actions.createApp,
      deleteApp: actions.deleteApp,
      activeAppPreviews: [],
      connections: EMPTY_CONNECTIONS,
      connectionsLoaded: true,
      connectProvider,
      openCheckout,
      refreshBalance,
      chatActive: false,
      credits: null,
      activePlan: null,
      sendChatMessage: actions.sendChatMessage,
      stopChatMessage,
      reportContent,
      generateUploadUrl,
      chat: EMPTY_CHAT_DATA,
    }),
    [
      actions,
      connectProvider,
      generateUploadUrl,
      openCheckout,
      refreshBalance,
      reportContent,
      stopChatMessage,
    ],
  )
}

/**
 * Live Convex backend hook (ONLY mount when inside a confirmed ConvexProvider!).
 */
export function useLiveWorkspaceData(
  selectedAppSlug: string | null,
  options: { chatVisible?: boolean; previewsVisible?: boolean; authReady?: boolean } = {},
): WorkspaceBackendData {
  const { chatVisible = true, previewsVisible = true, authReady = true } = options
  const [visibleLimit, setVisibleLimit] = useState(5)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const lastHistoryRef = useRef<{
    messages: ChatMessageItem[]
    hasMore: boolean
    isActive: boolean
    activeOrder: number | null
    threadId: string | null
  } | null>(null)

  const liveApps = useQuery(api.apps.index.list, {})
  const liveAccount = useQuery(api.auth.account, {})
  const [liveBalance, setLiveBalance] = useState<{ credits: number; plan: string | null } | null>(
    null,
  )
  const createAction = useAction(api.apps.index.create)
  const deleteAction = useAction(api.apps.index.delete)
  const liveConnections = useQuery(api.connections.index.status, {})
  const startFlow = useAction(api.connections.index.startFlow)
  const openPaymentCheckout = useAction(api.payments.open)
  const fetchPaymentStatus = useAction(api.payments.current)
  const submitFeedback = useMutation(api.feedback.submit)
  const liveHistory = useQuery(
    api.agent.index.listHistory,
    chatVisible ? { limit: visibleLimit } : 'skip',
  )
  useEffect(() => {
    if (liveHistory) {
      lastHistoryRef.current = liveHistory
      setLoadingEarlier(false)
    }
  }, [liveHistory])
  const effectiveHistory = liveHistory ?? lastHistoryRef.current
  const activeThreadId =
    chatVisible && effectiveHistory?.isActive && effectiveHistory.threadId
      ? effectiveHistory.threadId
      : null

  // O(1) incremental stream sync: metadata query only re-runs on stream start/finish,
  // and delta query only reads new chunks after each stream's local cursor.
  const streamMeta = useQuery(
    api.agent.index.getActiveStreamMeta,
    activeThreadId ? { threadId: activeThreadId } : 'skip',
  )
  const streamAccRef = useRef<Map<string, StreamAccum>>(new Map())
  const [streamCursors, setStreamCursors] = useState<Array<{ streamId: string; cursor: number }>>(
    [],
  )
  const [streamMessages, setStreamMessages] = useState<ChatMessageItem[]>([])

  useEffect(() => {
    if (!activeThreadId || !streamMeta?.length) {
      if (streamAccRef.current.size > 0) {
        streamAccRef.current.clear()
        setStreamCursors([])
        setStreamMessages([])
      }
      return
    }
    const activeIds = new Set(streamMeta.map((s) => s.streamId))
    for (const id of streamAccRef.current.keys()) {
      if (!activeIds.has(id)) streamAccRef.current.delete(id)
    }
    const nextCursors: Array<{ streamId: string; cursor: number }> = []
    for (const s of streamMeta) {
      let acc = streamAccRef.current.get(s.streamId)
      if (!acc) {
        acc = {
          streamId: s.streamId,
          order: s.order,
          stepOrder: s.stepOrder,
          cursor: 0,
          createdAt: Date.now(),
          text: '',
          tools: new Map(),
        }
        streamAccRef.current.set(s.streamId, acc)
      }
      nextCursors.push({ streamId: s.streamId, cursor: acc.cursor })
    }
    setStreamCursors((prev) =>
      prev.length === nextCursors.length &&
      prev.every(
        (p, i) => p.streamId === nextCursors[i]!.streamId && p.cursor === nextCursors[i]!.cursor,
      )
        ? prev
        : nextCursors,
    )
  }, [activeThreadId, streamMeta])

  const deltaBatch = useQuery(
    api.agent.index.getStreamDeltas,
    activeThreadId && streamCursors.length > 0
      ? { threadId: activeThreadId, cursors: streamCursors }
      : 'skip',
  )

  useEffect(() => {
    if (!deltaBatch?.length) return
    let changed = false
    for (const d of deltaBatch) {
      const acc = streamAccRef.current.get(d.streamId)
      if (!acc || d.end <= acc.cursor) continue
      applyStreamParts(acc, d.parts)
      acc.cursor = d.end
      changed = true
    }
    if (!changed) return
    const nextCursors: Array<{ streamId: string; cursor: number }> = []
    const byOrder = new Map<number, ChatMessageItem>()
    for (const acc of [...streamAccRef.current.values()].sort(
      (a, b) => a.order - b.order || a.stepOrder - b.stepOrder,
    )) {
      nextCursors.push({ streamId: acc.streamId, cursor: acc.cursor })
      const prev = byOrder.get(acc.order)
      const steps = [...acc.tools.values()]
      if (prev) {
        prev.text = prev.text && acc.text ? `${prev.text}\n\n${acc.text}` : prev.text || acc.text
        prev.toolSteps = [...prev.toolSteps, ...steps]
      } else {
        byOrder.set(acc.order, {
          id: acc.streamId,
          key: `${activeThreadId}-${acc.order}-${acc.stepOrder}`,
          order: acc.order,
          role: 'assistant',
          status: 'streaming',
          text: acc.text,
          createdAt: acc.createdAt,
          working: true,
          attachments: [],
          toolSteps: steps,
        })
      }
    }
    setStreamMessages([...byOrder.values()])
    setStreamCursors(nextCursors)
  }, [activeThreadId, deltaBatch])

  const sendMutation = useMutation(api.agent.index.sendMessage)
  const stopMutation = useMutation(api.agent.index.stopMessage)
  const uploadUrlMutation = useMutation(api.files.generateUploadUrl)

  const apps: AppItem[] = useMemo(() => {
    if (!liveApps) return []
    return liveApps.map((entry) => ({
      ...entry.app,
      _id: String(entry.app._id),
      deployments: entry.deployments.map((d) => ({ ...d, _id: String(d._id) })),
      activePreviewCount: entry.activePreviewCount,
      lastActivityAt: entry.lastActivityAt,
    }))
  }, [liveApps])

  const activeLiveAppId = useMemo(() => {
    const found = selectedAppSlug ? apps.find((a) => a.slug === selectedAppSlug) : null
    const id = (found ?? apps[0])?._id ?? null
    if (!id || id.startsWith('sample_') || id.startsWith('local_')) return null
    return id as Id<'apps'>
  }, [apps, selectedAppSlug])

  const livePreviews = useQuery(
    api.previews.index.list,
    activeLiveAppId && previewsVisible ? { appId: activeLiveAppId } : 'skip',
  )

  const liveMessages = useMemo(() => {
    const base = effectiveHistory?.messages ?? []
    if (!streamMessages.length) return base
    const merged = [...base]
    for (const sm of streamMessages) {
      const idx = merged.findIndex(
        (m) => m.key === sm.key || (m.order === sm.order && m.role === sm.role),
      )
      if (idx >= 0) merged[idx] = sm
      else merged.push(sm)
    }
    merged.sort((a, b) => a.order - b.order)
    return merged
  }, [effectiveHistory?.messages, streamMessages])

  const activeAppPreviews = useMemo<AppPreviewItem[]>(() => {
    if (!livePreviews) return []
    return livePreviews.map((entry) => ({
      _id: String(entry.preview._id),
      previewSlug: entry.preview.previewSlug,
      branchId: entry.preview.branchId,
      status: entry.preview.status,
      _creationTime: entry.preview._creationTime,
      deployments: entry.deployments.map((d) => ({ ...d, _id: String(d._id) })),
      proofUrls: entry.proofUrls.map((p) => ({
        storageId: String(p.storageId),
        url: p.url,
        ...(p.contentType ? { contentType: p.contentType } : {}),
        ...(p.label ? { label: p.label } : {}),
        ...(p.device ? { device: p.device } : {}),
        ...(p.stage ? { stage: p.stage } : {}),
      })),
      ...(entry.preview.verification ? { verification: entry.preview.verification } : {}),
    }))
  }, [livePreviews])

  const createApp = useCallback(
    async (input: { name: string; platforms: PlatformKey[]; features: Array<'authentication'> }) =>
      String(await createAction(input)),
    [createAction],
  )

  const deleteApp = useCallback(
    async (appId: string) => {
      await deleteAction({ appId: appId as Id<'apps'> })
    },
    [deleteAction],
  )

  const connections = useMemo<ConnectionsState>(
    () =>
      liveConnections ?? {
        github: null,
        convex: null,
        apple: false,
        play: false,
        appleAuth: false,
        googleAuth: false,
      },
    [liveConnections],
  )

  const connectProvider = useCallback(
    async (provider: 'github' | 'convex') => startFlow({ provider }),
    [startFlow],
  )

  const openCheckout = useCallback(
    async (productId: string) => {
      const res = await openPaymentCheckout({ productId })
      return res?.url ?? null
    },
    [openPaymentCheckout],
  )

  const refreshBalance = useCallback(async () => {
    if (!authReady) return
    try {
      const next = await fetchPaymentStatus({})
      if (next) {
        setLiveBalance({ credits: next.credits, plan: next.plan })
      }
    } catch {
      // Keep last known balance on transient network error.
    }
  }, [authReady, fetchPaymentStatus])

  const prevChatActiveRef = useRef(false)
  useEffect(() => {
    void refreshBalance()
  }, [refreshBalance])
  useEffect(() => {
    const isActive = Boolean(effectiveHistory?.isActive)
    if (prevChatActiveRef.current && !isActive) {
      void refreshBalance()
    }
    prevChatActiveRef.current = isActive
  }, [effectiveHistory?.isActive, refreshBalance])

  const loadEarlierMessages = useCallback(() => {
    if (!effectiveHistory?.hasMore || loadingEarlier) return
    setLoadingEarlier(true)
    setVisibleLimit((prev) => prev + 5)
  }, [effectiveHistory?.hasMore, loadingEarlier])

  const sendChatMessage = useCallback(
    async (text: string, attachments: SendAttachmentInput[] = []) => {
      const trimmed = text.trim()
      if (!trimmed && attachments.length === 0) return { steered: false }
      return sendMutation({
        message: trimmed || undefined,
        attachments:
          attachments.length > 0
            ? attachments.map(({ fileId, storageId, filename }) => ({
                fileId,
                ...(storageId ? { storageId } : {}),
                ...(filename ? { filename } : {}),
              }))
            : undefined,
      })
    },
    [sendMutation],
  )

  const stopChatMessage = useCallback(async () => {
    await stopMutation({})
  }, [stopMutation])

  const reportContent = useCallback(
    async (messageId: string, excerpt: string) => {
      await submitFeedback({
        kind: 'feedback',
        source: 'human',
        message: `Reported AI response (${messageId}): ${excerpt.slice(0, 240)}`,
        context: 'ai-content-report',
      })
    },
    [submitFeedback],
  )

  const generateUploadUrl = useCallback(
    async (contentType?: string) => uploadUrlMutation(contentType ? { contentType } : {}),
    [uploadUrlMutation],
  )

  const chat = useMemo<WorkspaceChatData>(
    () => ({
      messages: liveMessages,
      hasMoreMessages: Boolean(effectiveHistory?.hasMore),
      remainingEarlierCount: 5,
      loadingEarlier,
      loadEarlierMessages,
      chatLoading: chatVisible && effectiveHistory === null,
    }),
    [chatVisible, effectiveHistory, liveMessages, loadEarlierMessages, loadingEarlier],
  )

  const chatActive = Boolean(effectiveHistory?.isActive)
  const appsLoading = liveApps === undefined
  const connectionsLoaded = liveConnections !== undefined

  return useMemo(
    () => ({
      isAuthenticated: true,
      isDemo: false,
      userLabel: liveAccount?.label ?? null,
      apps,
      appsLoading,
      createApp,
      deleteApp,
      activeAppPreviews,
      connections,
      connectionsLoaded,
      connectProvider,
      openCheckout,
      refreshBalance,
      chatActive,
      credits: liveBalance?.credits ?? null,
      activePlan: liveBalance?.plan ?? null,
      sendChatMessage,
      stopChatMessage,
      reportContent,
      generateUploadUrl,
      chat,
    }),
    [
      activeAppPreviews,
      apps,
      appsLoading,
      chat,
      chatActive,
      connectProvider,
      connections,
      connectionsLoaded,
      createApp,
      deleteApp,
      generateUploadUrl,
      liveAccount?.label,
      liveBalance?.credits,
      liveBalance?.plan,
      openCheckout,
      refreshBalance,
      reportContent,
      sendChatMessage,
      stopChatMessage,
    ],
  )
}

export { useConvexAuth }
