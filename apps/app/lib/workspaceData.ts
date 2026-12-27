import { useAction, useConvexAuth, useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../packages/backend/convex/_generated/dataModel'
import { isEmbeddedFrame } from './urlSync'
import {
  type AppAccessLevel,
  type AppItem,
  type AppPreviewItem,
  type AppVisibility,
  type ChatMessageItem,
  type ChatToolStep,
  type ConnectionsState,
  type PlatformKey,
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
    visibility: 'private',
    access: 'owner',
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
    visibility: 'unlisted',
    access: 'owner',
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
    visibility: 'public',
    access: 'owner',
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
  updateAppVisibility: (appId: string, visibility: AppVisibility) => Promise<void>
  resumePreview: (previewId: string) => Promise<void>
  activeAppPreviews: AppPreviewItem[]
  connections: ConnectionsState
  connectionsLoaded: boolean
  connectProvider: (
    provider: 'github' | 'convex' | 'googleCloud',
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

const HISTORY_PAGE_SIZE = 20

const inferAttachmentKind = (mime = '', name = ''): 'image' | 'video' | 'file' =>
  mime.toLowerCase().startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(name)
    ? 'image'
    : mime.toLowerCase().startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(name)
      ? 'video'
      : 'file'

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
  tools: Map<string, ChatToolStep>
}

function extractToolExitCode(out: unknown): number | undefined {
  if (
    out &&
    typeof out === 'object' &&
    typeof (out as { exitCode?: unknown }).exitCode === 'number'
  ) {
    return (out as { exitCode: number }).exitCode
  }
  if (typeof out === 'string' && out.startsWith('{') && out.includes('"exitCode"')) {
    try {
      const parsed = JSON.parse(out) as { exitCode?: unknown }
      if (typeof parsed.exitCode === 'number') return parsed.exitCode
    } catch {
      // Ignore non-JSON tool output.
    }
  }
  return undefined
}

export function applyStreamParts(acc: StreamAccum, parts: unknown[]) {
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    if (p.type === 'text-delta' && typeof p.delta === 'string') {
      acc.text += p.delta
    } else if (p.type === 'tool-input-available' && typeof p.toolCallId === 'string') {
      acc.tools.set(p.toolCallId, {
        id: p.toolCallId,
        name: typeof p.toolName === 'string' ? p.toolName : 'tool',
        command: summarizeToolInput(p.input),
        state: 'input-available',
      })
    } else if (p.type === 'tool-output-available' && typeof p.toolCallId === 'string') {
      const existing = acc.tools.get(p.toolCallId)
      const exitCode = extractToolExitCode(p.output)
      if (existing) {
        existing.state = 'output-available'
        if (exitCode !== undefined) existing.exitCode = exitCode
      } else {
        acc.tools.set(p.toolCallId, {
          id: p.toolCallId,
          name: 'tool',
          command: '',
          state: 'output-available',
          ...(exitCode !== undefined && { exitCode }),
        })
      }
    } else if (p.type === 'tool-output-error' && typeof p.toolCallId === 'string') {
      const existing = acc.tools.get(p.toolCallId)
      if (existing) {
        existing.state = 'output-error'
        existing.exitCode = existing.exitCode ?? 1
      } else {
        acc.tools.set(p.toolCallId, {
          id: p.toolCallId,
          name: 'tool',
          command: '',
          state: 'output-error',
          exitCode: 1,
        })
      }
    }
  }
}

function mergeToolSteps(persisted: ChatToolStep[], streamed: ChatToolStep[]): ChatToolStep[] {
  if (!persisted.length) return streamed
  if (!streamed.length) return persisted
  const result = [...persisted]
  const indexById = new Map<string, number>()
  for (let i = 0; i < result.length; i++) {
    const id = result[i]?.id
    if (id) indexById.set(id, i)
  }
  for (const step of streamed) {
    if (step.id && indexById.has(step.id)) {
      const idx = indexById.get(step.id)!
      const prev = result[idx]!
      result[idx] = {
        ...prev,
        ...step,
        name: step.name && step.name !== 'tool' ? step.name : prev.name,
        command: step.command || prev.command,
        exitCode: step.exitCode ?? prev.exitCode,
      }
    } else {
      if (step.id) indexById.set(step.id, result.length)
      result.push(step)
    }
  }
  return result
}

const MAX_ACTIVE_STREAM_CURSORS = 16

function buildStreamMessages(
  threadId: string,
  streams: Iterable<StreamAccum>,
): ChatMessageItem[] {
  const byOrder = new Map<number, ChatMessageItem>()
  for (const acc of [...streams].sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)) {
    const prev = byOrder.get(acc.order)
    const steps = [...acc.tools.values()]
    if (prev) {
      prev.text = prev.text && acc.text ? `${prev.text}\n\n${acc.text}` : prev.text || acc.text
      prev.toolSteps = [...prev.toolSteps, ...steps]
    } else {
      byOrder.set(acc.order, {
        id: acc.streamId,
        key: `${threadId}-${acc.order}-${acc.stepOrder}`,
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
  return [...byOrder.values()]
}

export function mergeLiveChatMessages(
  base: ChatMessageItem[],
  streamMessages: ChatMessageItem[],
): ChatMessageItem[] {
  if (!streamMessages.length) return base
  const merged = [...base]
  for (const sm of streamMessages) {
    let idx = merged.findIndex((m) => m.key === sm.key)
    if (idx < 0) {
      for (let i = merged.length - 1; i >= 0; i--) {
        if (merged[i]!.order === sm.order && merged[i]!.role === sm.role) {
          idx = i
          break
        }
      }
    }
    if (idx >= 0) {
      const prev = merged[idx]!
      const prevText = prev.text.trim()
      const streamText = sm.text.trim()
      const combinedText =
        prevText && streamText
          ? prevText.endsWith(streamText)
            ? prev.text
            : `${prev.text}\n\n${sm.text}`
          : sm.text || prev.text
      merged[idx] = {
        ...prev,
        status: sm.status,
        working: true,
        text: combinedText,
        toolSteps: mergeToolSteps(prev.toolSteps, sm.toolSteps),
      }
    } else {
      merged.push(sm)
    }
  }
  merged.sort((a, b) => a.order - b.order)
  return merged
}

export function useRefreshOnSpend(refresh: () => unknown, enabled = true) {
  const version = useQuery(api.billing.usageVersion, enabled ? {} : 'skip')
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const seenRef = useRef<string | null | undefined>(undefined)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef(false)

  useEffect(() => {
    if (!enabled) {
      seenRef.current = undefined
      pendingRef.current = false
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }
    if (version === undefined) return
    if (seenRef.current === undefined) {
      seenRef.current = version
      return
    }
    if (seenRef.current === version) return
    seenRef.current = version
    if (timerRef.current) {
      pendingRef.current = true
      return
    }
    const schedule = () => {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        void refreshRef.current()
        if (pendingRef.current) {
          pendingRef.current = false
          schedule()
        }
      }, 1500)
    }
    schedule()
  }, [enabled, version])

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    },
    [],
  )
}

export function canUseLiveConvex(): boolean {
  if (!process.env.VITE_CONVEX_URL) return false
  if (isEmbeddedFrame()) return false
  return true
}

export const EMPTY_CONNECTIONS: ConnectionsState = {
  github: null,
  convex: null,
  googleCloud: null,
  apple: false,
  play: false,
  appleAuth: false,
  googleAuth: false,
  apns: false,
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
    updateAppVisibility: fail,
    resumePreview: fail,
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
      updateAppVisibility: actions.updateAppVisibility,
      resumePreview: actions.resumePreview,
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
  selectedAppKey: string | null,
  options: { chatVisible?: boolean; previewsVisible?: boolean; authReady?: boolean } = {},
): WorkspaceBackendData {
  const { chatVisible = true, previewsVisible = true, authReady = true } = options
  const lastHistoryRef = useRef<{
    messages: ChatMessageItem[]
    hasMore: boolean
    isActive: boolean
    activeOrder: number | null
    threadId: string | null
  } | null>(null)

  const liveApps = useQuery(api.apps.index.list, {})
  const liveAccount = useQuery(api.auth.account, {})
  const [balance, setBalance] = useState<{ credits: number; plan: string | null } | null>(null)
  const createAction = useAction(api.apps.index.create)
  const updateAction = useAction(api.apps.index.update)
  const deleteAction = useAction(api.apps.index.delete)
  const resumePreviewAction = useAction(api.previews.index.resume)
  const liveConnections = useQuery(api.connections.index.get, {})
  const startFlow = useAction(api.connections.index.startFlow)
  const openPaymentCheckout = useAction(api.payments.open)
  const fetchPaymentStatus = useAction(api.payments.current)
  const submitFeedback = useMutation(api.feedback.submit)
  const liveStatus = useQuery(api.agent.index.getStatus, chatVisible ? {} : 'skip')
  const {
    results: paginatedMessages,
    status: paginationStatus,
    loadMore,
  } = usePaginatedQuery(
    api.agent.index.getMessages,
    chatVisible ? { includeStreams: false } : 'skip',
    { initialNumItems: HISTORY_PAGE_SIZE },
  )
  const liveHistory = useMemo(() => {
    if (paginationStatus === 'LoadingFirstPage') return undefined
    const isActive = Boolean(liveStatus?.isActive)
    const activeOrder = liveStatus?.activeOrder ?? null
    const rawMessages = [...paginatedMessages]
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
    const mapped: ChatMessageItem[] = rawMessages.map((m) => {
      const parts = Array.isArray(m.parts) ? m.parts : []
      const attachments: ChatMessageItem['attachments'] = []
      const toolSteps: ChatMessageItem['toolSteps'] = []
      for (const raw of parts) {
        if (!raw || typeof raw !== 'object') continue
        const p = raw as Record<string, unknown>
        if (p.type === 'file' && typeof p.url === 'string' && p.url) {
          const filename = typeof p.filename === 'string' ? p.filename : 'Attachment'
          const mediaType = typeof p.mediaType === 'string' ? p.mediaType : undefined
          attachments.push({
            kind: inferAttachmentKind(mediaType, filename),
            url: p.url,
            filename,
            ...(mediaType ? { mediaType } : {}),
          })
        } else if (typeof p.type === 'string' && p.type.startsWith('tool-')) {
          const exitCode = extractToolExitCode(p.output)
          const toolCallId = typeof p.toolCallId === 'string' ? p.toolCallId : undefined
          toolSteps.push({
            ...(toolCallId ? { id: toolCallId } : {}),
            name: p.type.slice(5),
            command: summarizeToolInput(p.input),
            state: typeof p.state === 'string' ? p.state : 'done',
            ...(exitCode !== undefined ? { exitCode } : {}),
          })
        }
      }
      const role: 'user' | 'assistant' = m.role === 'user' ? 'user' : 'assistant'
      const working =
        role === 'assistant' &&
        (m.status === 'streaming' ||
          m.status === 'pending' ||
          (isActive && activeOrder !== null && m.order >= activeOrder))
      return {
        id: m.id,
        key: m.key,
        order: m.order,
        role,
        status: m.status,
        text: m.text ?? '',
        createdAt: m._creationTime,
        working,
        attachments,
        toolSteps,
      }
    })
    return {
      messages: mapped,
      hasMore: paginationStatus === 'CanLoadMore' || paginationStatus === 'LoadingMore',
      isActive,
      activeOrder,
      threadId: liveStatus?.threadId ?? null,
    }
  }, [
    liveStatus?.activeOrder,
    liveStatus?.isActive,
    liveStatus?.threadId,
    paginatedMessages,
    paginationStatus,
  ])
  useEffect(() => {
    if (liveHistory) {
      lastHistoryRef.current = liveHistory
    }
  }, [liveHistory])
  const effectiveHistory = liveHistory ?? lastHistoryRef.current
  const activeThreadId =
    chatVisible && effectiveHistory?.isActive && effectiveHistory.threadId
      ? effectiveHistory.threadId
      : null

  // Lightweight active-stream subscriptions (never re-runs getMessages on delta chunks).
  const streamStartOrder =
    effectiveHistory?.activeOrder != null ? Math.max(0, effectiveHistory.activeOrder - 1) : 0
  const streamList = useQuery(
    api.agent.index.getActiveStreams,
    activeThreadId
      ? {
          threadId: activeThreadId,
          streamArgs: { kind: 'list', startOrder: streamStartOrder },
        }
      : 'skip',
  )
  const streamMeta = useMemo(() => {
    if (!activeThreadId || streamList?.kind !== 'list') return undefined
    return streamList.messages
      .filter((s) => s.status === 'streaming')
      .slice(0, MAX_ACTIVE_STREAM_CURSORS)
  }, [activeThreadId, streamList])
  const streamAccRef = useRef<Map<string, StreamAccum>>(new Map())
  const streamThreadRef = useRef<string | null>(null)
  const [streamCursors, setStreamCursors] = useState<Array<{ streamId: string; cursor: number }>>(
    [],
  )
  const [streamMessages, setStreamMessages] = useState<ChatMessageItem[]>([])

  useEffect(() => {
    if (!activeThreadId) {
      streamThreadRef.current = null
      if (streamAccRef.current.size > 0) {
        streamAccRef.current.clear()
        setStreamCursors([])
        setStreamMessages([])
      }
      return
    }
    if (streamThreadRef.current !== activeThreadId) {
      streamThreadRef.current = activeThreadId
      if (streamAccRef.current.size > 0) {
        streamAccRef.current.clear()
        setStreamCursors([])
        setStreamMessages([])
      }
    }
    if (streamMeta === undefined) return
    if (streamMeta.length === 0) {
      if (streamAccRef.current.size > 0) {
        streamAccRef.current.clear()
        setStreamCursors([])
        setStreamMessages([])
      }
      return
    }
    const activeIds = new Set(streamMeta.map((s) => s.streamId))
    let removedAny = false
    for (const id of streamAccRef.current.keys()) {
      if (!activeIds.has(id)) {
        streamAccRef.current.delete(id)
        removedAny = true
      }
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
    if (removedAny) {
      setStreamMessages(buildStreamMessages(activeThreadId, streamAccRef.current.values()))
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

  const deltaResult = useQuery(
    api.agent.index.getActiveStreams,
    activeThreadId && streamCursors.length > 0
      ? {
          threadId: activeThreadId,
          streamArgs: { kind: 'deltas', cursors: streamCursors },
        }
      : 'skip',
  )
  const deltaBatch = deltaResult?.kind === 'deltas' ? deltaResult.deltas : undefined

  useEffect(() => {
    if (!activeThreadId || !deltaBatch?.length) return
    let changed = false
    for (const d of deltaBatch) {
      const acc = streamAccRef.current.get(d.streamId)
      if (!acc || d.end <= acc.cursor) continue
      applyStreamParts(acc, d.parts)
      acc.cursor = d.end
      changed = true
    }
    if (!changed) return
    const ordered = [...streamAccRef.current.values()].sort(
      (a, b) => a.order - b.order || a.stepOrder - b.stepOrder,
    )
    setStreamMessages(buildStreamMessages(activeThreadId, ordered))
    setStreamCursors(ordered.map((acc) => ({ streamId: acc.streamId, cursor: acc.cursor })))
  }, [activeThreadId, deltaBatch])

  const sendMutation = useMutation(api.agent.index.sendMessage)
  const stopMutation = useMutation(api.agent.index.stopMessage)
  const uploadUrlMutation = useMutation(api.files.generateUploadUrl)

  const apps: AppItem[] = useMemo(() => {
    if (!liveApps) return []
    return liveApps.map((entry) => ({
      _id: String(entry.app.appId),
      name: entry.app.name,
      slug: entry.app.slug,
      ...(entry.app.packageName ? { packageName: entry.app.packageName } : {}),
      ...(entry.app.iconUrl ? { iconUrl: entry.app.iconUrl } : {}),
      ...(entry.app.url ? { url: entry.app.url } : {}),
      platforms: entry.app.platforms as PlatformKey[],
      features: entry.app.features.filter((f): f is 'authentication' => f === 'authentication'),
      ...(entry.app.github
        ? { githubOwner: entry.app.github.owner, githubRepoName: entry.app.github.repoName }
        : {}),
      visibility: entry.app.visibility as AppVisibility,
      access: entry.app.access as AppAccessLevel,
      _creationTime: entry.app.createdAt,
      deployments: entry.deployments.map((d) => ({
        _id: String(d._id),
        platform: d.platform as PlatformKey,
        environment: (d.previewId ? 'preview' : 'production') as 'preview' | 'production',
        status: d.status,
        type: d.type,
        commitSha: d.commitSha,
        ...(d.url ? { url: d.url } : {}),
        ...(d.errorMessage ? { errorMessage: d.errorMessage } : {}),
        updatedAt: d.updatedAt,
        ...(d.artifacts ? { artifacts: d.artifacts } : {}),
      })),
      activePreviewCount: entry.previewCount,
      lastActivityAt: entry.lastActivityAt,
    }))
  }, [liveApps])

  const activeLiveApp = useMemo(() => {
    const found = selectedAppKey
      ? apps.find((a) => a._id === selectedAppKey || a.slug === selectedAppKey)
      : null
    const app = found ?? apps[0] ?? null
    if (!app || app._id.startsWith('sample_') || app._id.startsWith('local_')) return null
    return app
  }, [apps, selectedAppKey])

  const activeLiveAppId = activeLiveApp ? (activeLiveApp._id as Id<'apps'>) : null
  const canViewActivePreviews =
    activeLiveApp !== null && (activeLiveApp.access === 'owner' || activeLiveApp.access === 'write')

  const livePreviews = useQuery(
    api.previews.index.list,
    activeLiveAppId && canViewActivePreviews && previewsVisible
      ? { appId: activeLiveAppId }
      : 'skip',
  )

  const liveMessages = useMemo(
    () => mergeLiveChatMessages(effectiveHistory?.messages ?? [], streamMessages),
    [effectiveHistory?.messages, streamMessages],
  )

  const activeAppPreviews = useMemo<AppPreviewItem[]>(() => {
    if (!livePreviews) return []
    return livePreviews.map((entry) => ({
      _id: String(entry.preview.previewId),
      previewSlug: entry.preview.slug,
      branchId: entry.preview.branch,
      url: entry.preview.url,
      status: entry.preview.status,
      ...(entry.preview.archivedAt !== undefined ? { archivedAt: entry.preview.archivedAt } : {}),
      _creationTime: entry.preview.createdAt,
      deployments: entry.deployments.map((d) => ({
        _id: String(d._id),
        platform: d.platform as PlatformKey,
        environment: (d.previewId ? 'preview' : 'production') as 'preview' | 'production',
        status: d.status,
        type: d.type,
        commitSha: d.commitSha,
        ...(d.url ? { url: d.url } : {}),
        ...(d.errorMessage ? { errorMessage: d.errorMessage } : {}),
        updatedAt: d.updatedAt,
        ...(d.artifacts ? { artifacts: d.artifacts } : {}),
      })),
      proofUrls: [],
    }))
  }, [livePreviews])

  const createApp = useCallback(
    async (input: { name: string; platforms: PlatformKey[]; features: Array<'authentication'> }) =>
      String((await createAction(input)).appId),
    [createAction],
  )

  const deleteApp = useCallback(
    async (appId: string) => {
      await deleteAction({ appId: appId as Id<'apps'> })
    },
    [deleteAction],
  )

  const updateAppVisibility = useCallback(
    async (appId: string, visibility: AppVisibility) => {
      await updateAction({ appId: appId as Id<'apps'>, visibility })
    },
    [updateAction],
  )

  const resumePreview = useCallback(
    async (previewId: string) => {
      await resumePreviewAction({ previewId: previewId as Id<'previews'> })
    },
    [resumePreviewAction],
  )

  const connections = useMemo<ConnectionsState>(
    () =>
      liveConnections
        ? {
            github: liveConnections.github,
            convex: liveConnections.convex ? { teamSlug: liveConnections.convex.teamSlug } : null,
            googleCloud: liveConnections.googleCloud
              ? { email: liveConnections.googleCloud.email }
              : null,
            apple: Boolean(liveConnections.apple),
            play: Boolean(liveConnections.play),
            appleAuth: Boolean(liveConnections.appleAuth),
            googleAuth: Boolean(liveConnections.googleAuth),
            apns: Boolean(liveConnections.apns),
          }
        : EMPTY_CONNECTIONS,
    [liveConnections],
  )

  const connectProvider = useCallback(
    async (provider: 'github' | 'convex' | 'googleCloud') => startFlow({ provider }),
    [startFlow],
  )

  const openCheckout = useCallback(
    async (productId: string) => {
      const res = await openPaymentCheckout({ productId })
      return res?.url ?? null
    },
    [openPaymentCheckout],
  )

  const lastBalanceRefreshRef = useRef(0)
  const refreshBalance = useCallback(async () => {
    if (!authReady) return
    lastBalanceRefreshRef.current = Date.now()
    try {
      const next = await fetchPaymentStatus({})
      if (next) {
        setBalance({
          credits: Number.isFinite(next.credits) && next.credits > 0 ? Math.round(next.credits) : 0,
          plan: next.plan,
        })
      }
    } catch {
      // Keep last known balance on transient network error.
    }
  }, [authReady, fetchPaymentStatus])

  const prevChatActiveRef = useRef(false)
  useEffect(() => {
    if (!authReady) {
      setBalance(null)
      return
    }
    void refreshBalance()
  }, [authReady, liveAccount?.label, refreshBalance])
  useRefreshOnSpend(refreshBalance, authReady)
  useEffect(() => {
    if (!authReady || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined
    }
    const maybeRefresh = () => {
      if (Date.now() - lastBalanceRefreshRef.current >= 10_000) {
        void refreshBalance()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') maybeRefresh()
    }
    window.addEventListener('focus', maybeRefresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', maybeRefresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [authReady, refreshBalance])
  useEffect(() => {
    const isActive = Boolean(effectiveHistory?.isActive)
    if (prevChatActiveRef.current && !isActive) {
      void refreshBalance()
    }
    prevChatActiveRef.current = isActive
  }, [effectiveHistory?.isActive, refreshBalance])

  const loadingEarlier = paginationStatus === 'LoadingMore'
  const loadEarlierMessages = useCallback(() => {
    if (paginationStatus !== 'CanLoadMore') return
    loadMore(HISTORY_PAGE_SIZE)
  }, [loadMore, paginationStatus])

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
        ...(activeLiveAppId ? { metadata: { appId: String(activeLiveAppId) } } : {}),
      })
    },
    [activeLiveAppId, sendMutation],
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
      remainingEarlierCount: HISTORY_PAGE_SIZE,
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
      updateAppVisibility,
      resumePreview,
      activeAppPreviews,
      connections,
      connectionsLoaded,
      connectProvider,
      openCheckout,
      refreshBalance,
      chatActive,
      credits: balance?.credits ?? null,
      activePlan: balance?.plan ?? null,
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
      updateAppVisibility,
      resumePreview,
      generateUploadUrl,
      liveAccount?.label,
      balance,
      openCheckout,
      refreshBalance,
      reportContent,
      sendChatMessage,
      stopChatMessage,
    ],
  )
}

export { useConvexAuth }
