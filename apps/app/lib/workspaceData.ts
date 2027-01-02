import { useAction, useConvexAuth, useMutation, usePaginatedQuery, useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../packages/backend/convex/_generated/dataModel'
import { inferAttachmentKind } from './attachments'
import { hasStoredConvexSession, isSyntheticCanvasAccount } from './authSession'
import { computeStudioPollPlan } from './studioPoll'
import type {
  AppAccessLevel,
  AppDeployment,
  AppFeatureKey,
  AppItem,
  AppPreviewItem,
  AppVisibility,
  ChatMessageItem,
  ChatToolStep,
  ConnectionsState,
  PlatformKey,
  SandboxCanvasState,
} from './types'
import { canUseLiveConvex, useCanUseLiveConvex } from './liveConvex'

const NOW = 1_765_800_000_000
const HISTORY_PAGE_SIZE = 20
const MAX_ACTIVE_STREAM_CURSORS = 16

export const BILLING_RETURN_RETRY_DELAYS_MS = [1_500, 3_000, 6_000] as const

export type BalanceSnapshot = { credits: number; plan: string | null }

export type PendingBillingReturnState = {
  baseline: BalanceSnapshot | null
  attempts: number
  maxAttempts: number
  delaysMs: readonly number[]
}

export function createPendingBillingReturnState(
  baseline: BalanceSnapshot | null,
  delaysMs: readonly number[] = BILLING_RETURN_RETRY_DELAYS_MS,
): PendingBillingReturnState {
  return {
    baseline,
    attempts: 0,
    maxAttempts: 1 + delaysMs.length,
    delaysMs,
  }
}

export function shouldClearPendingBillingReturn(authReady: boolean, authLoading: boolean): boolean {
  return !authReady && !authLoading
}

export function extractBillingSuccessStripTarget(href: string): string | null {
  try {
    const url = new URL(href)
    if (!url.searchParams.getAll('billing').includes('success')) return null
    url.searchParams.delete('billing')
    const search = url.searchParams.toString()
    return `${url.pathname}${search ? `?${search}` : ''}${url.hash}`
  } catch {
    return null
  }
}

export function hasBalanceImproved(
  baseline: BalanceSnapshot | null,
  current: BalanceSnapshot,
): boolean {
  if (!baseline) return false
  return (
    current.credits > baseline.credits || (current.plan !== null && current.plan !== baseline.plan)
  )
}

export async function runBillingReturnSync(opts: {
  initialBalance?: BalanceSnapshot | null
  state?: PendingBillingReturnState
  fetchStatus: () => Promise<BalanceSnapshot | null>
  isCancelled: () => boolean
  delaysMs?: readonly number[]
  wait?: (ms: number) => Promise<boolean>
}): Promise<{
  attempts: number
  updated: boolean
  latest: BalanceSnapshot | null
  exhausted: boolean
}> {
  const state =
    opts.state ??
    createPendingBillingReturnState(
      opts.initialBalance ?? null,
      opts.delaysMs ?? BILLING_RETURN_RETRY_DELAYS_MS,
    )
  const wait =
    opts.wait ??
    ((ms: number) =>
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(!opts.isCancelled()), ms)
      }))
  let latest: BalanceSnapshot | null = null

  const pollOnce = async (): Promise<'improved' | 'cancelled' | 'continue'> => {
    if (opts.isCancelled()) return 'cancelled'
    if (state.attempts >= state.maxAttempts) return 'continue'
    let next: BalanceSnapshot | null = null
    try {
      next = await opts.fetchStatus()
    } catch {
      next = null
    }
    if (opts.isCancelled()) return 'cancelled'
    state.attempts += 1
    if (next) {
      latest = next
      if (state.baseline !== null) {
        if (hasBalanceImproved(state.baseline, next)) return 'improved'
      } else {
        state.baseline = next
      }
    }
    return 'continue'
  }

  if (state.attempts < state.maxAttempts) {
    const first = await pollOnce()
    if (first === 'improved') {
      return { attempts: state.attempts, updated: true, latest, exhausted: true }
    }
    if (first === 'cancelled') {
      return { attempts: state.attempts, updated: false, latest, exhausted: false }
    }
  }

  while (state.attempts < state.maxAttempts && !opts.isCancelled()) {
    const delayIndex = Math.min(Math.max(0, state.attempts - 1), state.delaysMs.length - 1)
    const delay = state.delaysMs[delayIndex]
    if (delay === undefined) break
    const ok = await wait(delay)
    if (!ok || opts.isCancelled()) {
      return { attempts: state.attempts, updated: false, latest, exhausted: false }
    }
    const next = await pollOnce()
    if (next === 'improved') {
      return { attempts: state.attempts, updated: true, latest, exhausted: true }
    }
    if (next === 'cancelled') {
      return { attempts: state.attempts, updated: false, latest, exhausted: false }
    }
  }

  return {
    attempts: state.attempts,
    updated: false,
    latest,
    exhausted: !opts.isCancelled() && state.attempts >= state.maxAttempts,
  }
}

const dep = (
  _id: string,
  platform: PlatformKey,
  status: AppDeployment['status'],
  type: AppDeployment['type'],
  commitSha: string,
  url: string,
  ago: number,
): AppDeployment => ({
  _id,
  platform,
  environment: 'production',
  status,
  type,
  commitSha,
  url,
  updatedAt: NOW - ago,
})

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
      dep(
        'dep_sg_web',
        'web',
        'success',
        'native',
        '8f4c12a',
        'https://snowglobe-3d.disposabl.dev',
        120_000,
      ),
      dep(
        'dep_sg_ios',
        'ios',
        'success',
        'ota',
        '8f4c12a',
        'https://snowglobe-3d.disposabl.dev/download?file=ios-latest',
        180_000,
      ),
      dep(
        'dep_sg_and',
        'android',
        'building',
        'ota',
        '8f4c12a',
        'https://snowglobe-3d.disposabl.dev/download?file=android-latest',
        90_000,
      ),
      dep(
        'dep_sg_mac',
        'macos',
        'success',
        'native',
        '7e2109b',
        'https://snowglobe-3d.disposabl.dev/download?file=macos-latest',
        3_600_000,
      ),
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
      dep(
        'dep_nd_web',
        'web',
        'success',
        'native',
        'a12e44c',
        'https://neon-drift.disposabl.dev',
        3_900_000,
      ),
      dep(
        'dep_nd_ios',
        'ios',
        'success',
        'native',
        'a12e44c',
        'https://neon-drift.disposabl.dev/download?file=ios-nd',
        4_200_000,
      ),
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
    features: Array<AppFeatureKey>
  }) => Promise<string>
  deleteApp: (appId: string) => Promise<void>
  updateAppVisibility: (appId: string, visibility: AppVisibility) => Promise<void>
  resumePreview: (previewId: string) => Promise<void>
  activeAppPreviews: AppPreviewItem[]
  connections: ConnectionsState
  connectionsLoaded: boolean
  connectProvider: (
    provider: 'github' | 'convex' | 'googleCloud' | 'posthog',
  ) => Promise<{ url: string; fallbackUrl?: string } | null>
  openCheckout: (productId: string) => Promise<string | null>
  refreshBalance: () => Promise<void>
  sandboxCanvas: SandboxCanvasState
  refreshSandboxCanvas: (opts?: { attach?: boolean; force?: boolean }) => Promise<void>
  chatActive: boolean
  credits: number | null
  activePlan: string | null
  sendChatMessage: (
    text: string,
    attachments?: SendAttachmentInput[],
  ) => Promise<{ steered: boolean }>
  stopChatMessage: () => Promise<void>
  reportContent: (messageId: string, excerpt: string) => Promise<void>
  generateUploadUrl: (
    contentType?: string,
  ) => Promise<{ fileId: string; url: string; method: 'PUT' | 'POST'; contentType: string } | null>
  chat: WorkspaceChatData
}

const TOOL_KEYS = [
  'command',
  'cmd',
  'script',
  'path',
  'query',
  'task',
  'brief',
  'summary',
  'name',
] as const

const summarizeToolInput = (input: unknown) => {
  if (!input || typeof input !== 'object') return ''
  const r = input as Record<string, unknown>
  for (const k of TOOL_KEYS)
    if (typeof r[k] === 'string' && r[k]) return (r[k] as string).trim().slice(0, 120)
  return ''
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
    } catch {}
  }
  return undefined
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

function applyStreamParts(acc: StreamAccum, parts: unknown[]) {
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    if (p.type === 'text-delta' && typeof p.delta === 'string') {
      acc.text += p.delta
    } else if (typeof p.toolCallId === 'string') {
      const id = p.toolCallId
      if (p.type === 'tool-input-available') {
        acc.tools.set(id, {
          id,
          name: typeof p.toolName === 'string' ? p.toolName : 'tool',
          command: summarizeToolInput(p.input),
          state: 'input-available',
        })
      } else if (p.type === 'tool-output-available' || p.type === 'tool-output-error') {
        const isErr = p.type === 'tool-output-error'
        const prev = acc.tools.get(id)
        const exitCode = isErr ? (prev?.exitCode ?? 1) : extractToolExitCode(p.output)
        acc.tools.set(id, {
          id,
          name: prev?.name ?? 'tool',
          command: prev?.command ?? '',
          state: isErr ? 'output-error' : 'output-available',
          ...(exitCode !== undefined && { exitCode }),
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
  result.forEach((s, i) => s.id && indexById.set(s.id, i))
  for (const step of streamed) {
    const idx = step.id ? indexById.get(step.id) : undefined
    if (idx !== undefined) {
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

function buildStreamMessages(threadId: string, streams: Iterable<StreamAccum>): ChatMessageItem[] {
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

function mergeLiveChatMessages(
  base: ChatMessageItem[],
  streamMessages: ChatMessageItem[],
): ChatMessageItem[] {
  if (!streamMessages.length) return base
  const merged = [...base]
  for (const sm of streamMessages) {
    let idx = merged.findIndex((m) => m.key === sm.key)
    if (idx < 0) idx = merged.findLastIndex((m) => m.order === sm.order && m.role === sm.role)
    if (idx >= 0) {
      const prev = merged[idx]!
      const pt = prev.text.trim()
      const st = sm.text.trim()
      merged[idx] = {
        ...prev,
        status: sm.status,
        working: true,
        text:
          pt && st
            ? pt.endsWith(st)
              ? prev.text
              : `${prev.text}\n\n${sm.text}`
            : sm.text || prev.text,
        toolSteps: mergeToolSteps(prev.toolSteps, sm.toolSteps),
      }
    } else merged.push(sm)
  }
  return merged.sort((a, b) => a.order - b.order)
}

const mapDeployment = (d: {
  _id: unknown
  platform: string
  previewId?: unknown
  status: AppDeployment['status']
  type: AppDeployment['type']
  commitSha: string
  url?: string
  errorMessage?: string
  updatedAt: number
  artifacts?: AppDeployment['artifacts']
}): AppDeployment => ({
  _id: String(d._id),
  platform: d.platform as PlatformKey,
  environment: d.previewId ? 'preview' : 'production',
  status: d.status,
  type: d.type,
  commitSha: d.commitSha,
  ...(d.url && { url: d.url }),
  ...(d.errorMessage && { errorMessage: d.errorMessage }),
  updatedAt: d.updatedAt,
  ...(d.artifacts && { artifacts: d.artifacts }),
})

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
    if (seenRef.current === undefined || seenRef.current === version) {
      seenRef.current = version
      return
    }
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

export { canUseLiveConvex, hasStoredConvexSession, isSyntheticCanvasAccount, useCanUseLiveConvex }

const EMPTY_CONNECTIONS: ConnectionsState = {
  github: null,
  convex: null,
  googleCloud: null,
  posthog: null,
  apple: false,
  play: false,
  appleAuth: false,
  googleAuth: false,
  apns: false,
}
const EMPTY_CHAT: WorkspaceChatData = {
  messages: [],
  hasMoreMessages: false,
  remainingEarlierCount: 0,
  loadingEarlier: false,
  loadEarlierMessages: () => {},
  chatLoading: false,
}
const EMPTY_SANDBOX_CANVAS: SandboxCanvasState = {
  running: false,
  boardReady: false,
  boardStarting: false,
  studioUrl: null,
  appId: null,
  state: 'stopped',
  loading: false,
}
const NOOP_ASYNC = async () => {}
const NULL_ASYNC = async () => null

/** Offline / unauthenticated workspace hook (calls ZERO convex/react hooks). */
export function useOfflineWorkspaceData(
  _selectedAppSlug: string | null,
  options?: { reason?: WorkspaceOfflineReason; onRequireLogin?: () => void; demo?: boolean },
): WorkspaceBackendData {
  const liveConvex = useCanUseLiveConvex()
  const reason = options?.reason ?? (liveConvex ? 'unauthenticated' : 'offline')
  const onRequireLogin = options?.onRequireLogin
  const demo = Boolean(options?.demo)
  return useMemo(() => {
    const fail = async (): Promise<never> => {
      if (reason === 'unauthenticated') onRequireLogin?.()
      throw new WorkspaceOfflineError(reason)
    }
    return {
      isAuthenticated: false,
      isDemo: true,
      userLabel: null,
      apps: demo ? SAMPLE_APPS : [],
      appsLoading: false,
      createApp: fail,
      deleteApp: fail,
      updateAppVisibility: fail,
      resumePreview: fail,
      activeAppPreviews: [],
      connections: EMPTY_CONNECTIONS,
      connectionsLoaded: true,
      connectProvider: NULL_ASYNC,
      openCheckout: NULL_ASYNC,
      refreshBalance: NOOP_ASYNC,
      sandboxCanvas: EMPTY_SANDBOX_CANVAS,
      refreshSandboxCanvas: NOOP_ASYNC,
      chatActive: false,
      credits: null,
      activePlan: null,
      sendChatMessage: fail,
      stopChatMessage: NOOP_ASYNC,
      reportContent: NOOP_ASYNC,
      generateUploadUrl: NULL_ASYNC,
      chat: EMPTY_CHAT,
    }
  }, [demo, onRequireLogin, reason])
}

function useActiveStreams(activeThreadId: string | null, startOrder: number): ChatMessageItem[] {
  const streamList = useQuery(
    api.agent.index.getActiveStreams,
    activeThreadId
      ? { threadId: activeThreadId, streamArgs: { kind: 'list', startOrder } }
      : 'skip',
  )
  const streamMeta = useMemo(
    () =>
      activeThreadId && streamList?.kind === 'list'
        ? streamList.messages
            .filter((s) => s.status === 'streaming')
            .slice(0, MAX_ACTIVE_STREAM_CURSORS)
        : undefined,
    [activeThreadId, streamList],
  )
  const accRef = useRef<Map<string, StreamAccum>>(new Map())
  const threadRef = useRef<string | null>(null)
  const [cursors, setCursors] = useState<Array<{ streamId: string; cursor: number }>>([])
  const [streamMessages, setStreamMessages] = useState<ChatMessageItem[]>([])

  useEffect(() => {
    const clear = () => {
      if (!accRef.current.size) return
      accRef.current.clear()
      setCursors([])
      setStreamMessages([])
    }
    if (!activeThreadId) {
      threadRef.current = null
      return clear()
    }
    if (threadRef.current !== activeThreadId) {
      threadRef.current = activeThreadId
      clear()
    }
    if (streamMeta === undefined) return
    if (!streamMeta.length) return clear()

    const activeIds = new Set(streamMeta.map((s) => s.streamId))
    let removed = false
    for (const id of accRef.current.keys())
      if (!activeIds.has(id)) {
        accRef.current.delete(id)
        removed = true
      }
    const next = streamMeta.map((s) => {
      let acc = accRef.current.get(s.streamId)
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
        accRef.current.set(s.streamId, acc)
      }
      return { streamId: s.streamId, cursor: acc.cursor }
    })
    if (removed) setStreamMessages(buildStreamMessages(activeThreadId, accRef.current.values()))
    setCursors((prev) =>
      prev.length === next.length &&
      prev.every((p, i) => p.streamId === next[i]!.streamId && p.cursor === next[i]!.cursor)
        ? prev
        : next,
    )
  }, [activeThreadId, streamMeta])

  const deltaResult = useQuery(
    api.agent.index.getActiveStreams,
    activeThreadId && cursors.length > 0
      ? { threadId: activeThreadId, streamArgs: { kind: 'deltas', cursors } }
      : 'skip',
  )
  const deltaBatch = deltaResult?.kind === 'deltas' ? deltaResult.deltas : undefined

  useEffect(() => {
    if (!activeThreadId || !deltaBatch?.length) return
    let changed = false
    for (const d of deltaBatch) {
      const acc = accRef.current.get(d.streamId)
      if (!acc || d.end <= acc.cursor) continue
      applyStreamParts(acc, d.parts)
      acc.cursor = d.end
      changed = true
    }
    if (!changed) return
    const ordered = [...accRef.current.values()].sort(
      (a, b) => a.order - b.order || a.stepOrder - b.stepOrder,
    )
    setStreamMessages(buildStreamMessages(activeThreadId, ordered))
    setCursors(ordered.map((a) => ({ streamId: a.streamId, cursor: a.cursor })))
  }, [activeThreadId, deltaBatch])

  return streamMessages
}

/** Live Convex backend hook (ONLY mount inside a confirmed ConvexProvider). */
export function useLiveWorkspaceData(
  selectedAppKey: string | null,
  options: {
    chatVisible?: boolean
    previewsVisible?: boolean
    studioPreviewOpen?: boolean
    authReady?: boolean
  } = {},
): WorkspaceBackendData {
  const {
    chatVisible = true,
    previewsVisible = true,
    studioPreviewOpen = false,
    authReady = true,
  } = options
  const lastHistoryRef = useRef<{
    messages: ChatMessageItem[]
    hasMore: boolean
    isActive: boolean
    activeOrder: number | null
    threadId: string | null
  } | null>(null)
  const [balance, setBalance] = useState<{ credits: number; plan: string | null } | null>(null)

  const liveApps = useQuery(api.apps.index.list, {})
  const liveAccount = useQuery(api.auth.account, {})
  const liveConnections = useQuery(api.connections.index.get, {})
  const liveStatus = useQuery(api.agent.index.getStatus, chatVisible ? {} : 'skip')
  const createAction = useAction(api.apps.index.create)
  const updateAction = useAction(api.apps.index.update)
  const deleteAction = useAction(api.apps.index.delete)
  const resumePreviewAction = useAction(api.previews.index.resume)
  const startFlow = useAction(api.connections.index.startFlow)
  const openPaymentCheckout = useAction(api.payments.open)
  const fetchPaymentStatus = useAction(api.payments.current)
  const fetchStudioSession = useAction(api.canvas.getStudioSession)
  const submitFeedback = useMutation(api.feedback.submit)
  const sendMutation = useMutation(api.agent.index.sendMessage)
  const stopMutation = useMutation(api.agent.index.stopMessage)
  const uploadUrlMutation = useMutation(api.files.generateUploadUrl)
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
    const messages: ChatMessageItem[] = [...paginatedMessages]
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
      .map((m) => {
        const attachments: ChatMessageItem['attachments'] = []
        const toolSteps: ChatMessageItem['toolSteps'] = []
        for (const raw of Array.isArray(m.parts) ? m.parts : []) {
          if (!raw || typeof raw !== 'object') continue
          const p = raw as Record<string, unknown>
          if (p.type === 'file' && typeof p.url === 'string' && p.url) {
            const filename = typeof p.filename === 'string' ? p.filename : 'Attachment'
            const mediaType = typeof p.mediaType === 'string' ? p.mediaType : undefined
            attachments.push({
              kind: inferAttachmentKind(mediaType, filename),
              url: p.url,
              filename,
              ...(mediaType && { mediaType }),
            })
          } else if (typeof p.type === 'string' && p.type.startsWith('tool-')) {
            const exitCode = extractToolExitCode(p.output)
            const id = typeof p.toolCallId === 'string' ? p.toolCallId : undefined
            toolSteps.push({
              ...(id && { id }),
              name: p.type.slice(5),
              command: summarizeToolInput(p.input),
              state: typeof p.state === 'string' ? p.state : 'done',
              ...(exitCode !== undefined && { exitCode }),
            })
          }
        }
        const role = m.role === 'user' ? ('user' as const) : ('assistant' as const)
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
      messages,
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
    if (liveHistory) lastHistoryRef.current = liveHistory
  }, [liveHistory])
  const effectiveHistory = liveHistory ?? lastHistoryRef.current
  const activeThreadId =
    chatVisible && effectiveHistory?.isActive && effectiveHistory.threadId
      ? effectiveHistory.threadId
      : null
  const streamMessages = useActiveStreams(
    activeThreadId,
    effectiveHistory?.activeOrder != null ? Math.max(0, effectiveHistory.activeOrder - 1) : 0,
  )

  const apps: AppItem[] = useMemo(() => {
    const mapped = (liveApps ?? []).map((e) => ({
      _id: String(e.app.appId),
      name: e.app.name,
      slug: e.app.slug,
      ...(e.app.packageName && { packageName: e.app.packageName }),
      ...(e.app.iconUrl && { iconUrl: e.app.iconUrl }),
      ...(e.app.url && { url: e.app.url }),
      ...(e.app.customDomain && { customDomain: e.app.customDomain }),
      platforms: e.app.platforms as PlatformKey[],
      features: e.app.features.filter(
        (f): f is AppFeatureKey =>
          f === 'authentication' || f === 'payments' || f === 'notifications' || f === 'analytics',
      ),
      ...(e.app.github && {
        githubOwner: e.app.github.owner,
        githubRepoName: e.app.github.repoName,
      }),
      visibility: e.app.visibility as AppVisibility,
      access: e.app.access as AppAccessLevel,
      _creationTime: e.app.createdAt,
      deployments: e.deployments.map(mapDeployment),
      activePreviewCount: e.previewCount,
      lastActivityAt: e.lastActivityAt,
    }))
    if (
      liveApps !== undefined &&
      mapped.length === 0 &&
      isSyntheticCanvasAccount(liveAccount?.label)
    ) {
      return SAMPLE_APPS
    }
    return mapped
  }, [liveAccount?.label, liveApps])

  const activeLiveApp = useMemo(() => {
    const app =
      (selectedAppKey
        ? apps.find((a) => a._id === selectedAppKey || a.slug === selectedAppKey)
        : null) ??
      apps[0] ??
      null
    return !app || app._id.startsWith('sample_') || app._id.startsWith('local_') ? null : app
  }, [apps, selectedAppKey])
  const activeLiveAppId = activeLiveApp ? (activeLiveApp._id as Id<'apps'>) : null
  const canViewPreviews =
    activeLiveApp !== null && (activeLiveApp.access === 'owner' || activeLiveApp.access === 'write')
  const livePreviews = useQuery(
    api.previews.index.list,
    activeLiveAppId && canViewPreviews && previewsVisible ? { appId: activeLiveAppId } : 'skip',
  )

  const liveMessages = useMemo(
    () => mergeLiveChatMessages(effectiveHistory?.messages ?? [], streamMessages),
    [effectiveHistory?.messages, streamMessages],
  )
  const activeAppPreviews = useMemo<AppPreviewItem[]>(
    () =>
      (livePreviews ?? []).map((e) => ({
        _id: String(e.preview.previewId),
        previewSlug: e.preview.slug,
        branchId: e.preview.branch,
        url: e.preview.url,
        status: e.preview.status,
        ...(e.preview.archivedAt !== undefined && { archivedAt: e.preview.archivedAt }),
        _creationTime: e.preview.createdAt,
        deployments: e.deployments.map(mapDeployment),
        proofUrls: [],
      })),
    [livePreviews],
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
            posthog: liveConnections.posthog
              ? {
                  organizationName: liveConnections.posthog.organizationName,
                  region: liveConnections.posthog.region,
                  connectedAt: liveConnections.posthog.connectedAt,
                  ...(liveConnections.posthog.email
                    ? { email: liveConnections.posthog.email }
                    : {}),
                }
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

  const [sandboxCanvas, setSandboxCanvas] = useState<SandboxCanvasState>(EMPTY_SANDBOX_CANVAS)
  const [idleAttachAttempts, setIdleAttachAttempts] = useState(0)
  const studioReqSeqRef = useRef(0)
  const studioAttachInFlightRef = useRef(false)
  const lastStudioProbeRef = useRef(0)
  const chatActive = Boolean(effectiveHistory?.isActive)
  const chatActiveRef = useRef(chatActive)
  chatActiveRef.current = chatActive
  const activeStudioAppSlug = activeLiveApp?.slug
  const activeStudioRepoName = activeLiveApp?.githubRepoName
  const studioAppKey = `${activeStudioAppSlug ?? ''}:${activeStudioRepoName ?? ''}`

  const refreshSandboxCanvas = useCallback(
    async (opts?: { attach?: boolean; force?: boolean }) => {
      if (!authReady) return
      const passiveOnly = !opts?.attach
      const force = Boolean(opts?.force)
      if (studioAttachInFlightRef.current && !force) return
      if (!passiveOnly && force) setIdleAttachAttempts(0)
      const seq = ++studioReqSeqRef.current
      if (!passiveOnly) studioAttachInFlightRef.current = true
      lastStudioProbeRef.current = Date.now()
      setSandboxCanvas((prev) => (prev.loading ? prev : { ...prev, loading: true }))
      try {
        const res = await fetchStudioSession({
          ...(activeStudioAppSlug ? { appSlug: activeStudioAppSlug } : {}),
          ...(activeStudioRepoName ? { repoName: activeStudioRepoName } : {}),
          ...(passiveOnly ? { passiveOnly: true } : {}),
        })
        if (seq !== studioReqSeqRef.current) return
        const isRunning = Boolean(res?.running)
        const nextReady = Boolean(res?.boardReady)
        const nextUrl = res?.studioUrl ?? null
        if (!passiveOnly) {
          if (!isRunning || (nextReady && nextUrl) || chatActiveRef.current) {
            setIdleAttachAttempts(0)
          } else {
            setIdleAttachAttempts((n) => n + 1)
          }
        }
        setSandboxCanvas((prev) => {
          if (!isRunning) {
            return {
              running: false,
              boardReady: false,
              boardStarting: false,
              studioUrl: null,
              appId: null,
              state: res?.state ?? 'stopped',
              loading: false,
            }
          }
          if (passiveOnly) {
            return {
              ...prev,
              running: true,
              state: res?.state ?? prev.state,
              loading: false,
            }
          }
          return {
            running: true,
            boardReady: nextReady,
            boardStarting: Boolean(res?.boardStarting),
            studioUrl: nextUrl,
            appId: res?.appId ?? null,
            state: res?.state ?? 'running',
            loading: false,
          }
        })
      } catch {
        if (seq !== studioReqSeqRef.current) return
        if (!passiveOnly && !chatActiveRef.current) {
          setIdleAttachAttempts((n) => n + 1)
        }
        setSandboxCanvas((prev) => ({ ...prev, loading: false }))
      } finally {
        if (!passiveOnly && seq === studioReqSeqRef.current) {
          studioAttachInFlightRef.current = false
        }
      }
    },
    [activeStudioAppSlug, activeStudioRepoName, authReady, fetchStudioSession],
  )

  const { isLoading: authLoading } = useConvexAuth()
  const lastRefreshRef = useRef(0)
  const balanceRef = useRef<BalanceSnapshot | null>(null)
  balanceRef.current = balance
  const balanceSeqRef = useRef(0)
  const balanceInFlightRef = useRef<Promise<BalanceSnapshot | null> | null>(null)
  const pendingBillingReturnRef = useRef<PendingBillingReturnState | null>(null)

  const fetchBalance = useCallback(async (): Promise<BalanceSnapshot | null> => {
    if (!authReady) return null
    if (balanceInFlightRef.current) return balanceInFlightRef.current
    const seq = ++balanceSeqRef.current
    lastRefreshRef.current = Date.now()
    let request: Promise<BalanceSnapshot | null> | null = null
    request = (async (): Promise<BalanceSnapshot | null> => {
      try {
        const next = await fetchPaymentStatus({})
        if (seq !== balanceSeqRef.current || !next) return null
        const snapshot: BalanceSnapshot = {
          credits: Number.isFinite(next.credits) && next.credits > 0 ? Math.round(next.credits) : 0,
          plan: next.plan,
        }
        balanceRef.current = snapshot
        setBalance(snapshot)
        return snapshot
      } catch {
        return null
      } finally {
        if (balanceInFlightRef.current === request) balanceInFlightRef.current = null
      }
    })()
    balanceInFlightRef.current = request
    return request
  }, [authReady, fetchPaymentStatus])

  const refreshBalance = useCallback(async () => {
    await fetchBalance()
  }, [fetchBalance])

  const prevActiveRef = useRef(false)
  const attemptedAttachRef = useRef(false)
  const lastAttachedAppKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!authReady) {
      balanceSeqRef.current++
      balanceInFlightRef.current = null
      balanceRef.current = null
      if (shouldClearPendingBillingReturn(authReady, authLoading)) {
        pendingBillingReturnRef.current = null
      }
      setBalance(null)
      return
    }
    void refreshBalance()
  }, [authLoading, authReady, liveAccount?.label, refreshBalance])
  useEffect(() => {
    if (process.env.ONE_PLATFORM === 'web') {
      if (!authReady) return
      const win = globalThis as unknown as {
        location?: { href?: string }
        history?: { state?: unknown; replaceState?: (s: unknown, t: string, url: string) => void }
      }
      const href = win.location?.href
      if (typeof href === 'string') {
        const stripTarget = extractBillingSuccessStripTarget(href)
        if (stripTarget !== null) {
          pendingBillingReturnRef.current = createPendingBillingReturnState(balanceRef.current)
          try {
            win.history?.replaceState?.(win.history.state, '', stripTarget)
          } catch {}
        }
      }
      const pendingState = pendingBillingReturnRef.current
      if (!pendingState) return
      let cancelled = false
      let activeTimer: ReturnType<typeof setTimeout> | null = null
      let resolveActiveWait: ((ok: boolean) => void) | null = null
      const wait = (ms: number) =>
        new Promise<boolean>((resolve) => {
          if (cancelled) return resolve(false)
          resolveActiveWait = resolve
          activeTimer = setTimeout(() => {
            activeTimer = null
            resolveActiveWait = null
            resolve(!cancelled)
          }, ms)
        })
      void runBillingReturnSync({
        state: pendingState,
        fetchStatus: fetchBalance,
        isCancelled: () => cancelled,
        wait,
      }).then((result) => {
        if (
          !cancelled &&
          (result.updated || result.exhausted) &&
          pendingBillingReturnRef.current === pendingState
        ) {
          pendingBillingReturnRef.current = null
        }
      })
      return () => {
        cancelled = true
        if (activeTimer) {
          clearTimeout(activeTimer)
          activeTimer = null
        }
        if (resolveActiveWait) {
          const done = resolveActiveWait
          resolveActiveWait = null
          done(false)
        }
      }
    }
    return undefined
  }, [authReady, fetchBalance])
  useEffect(() => {
    if (!authReady) {
      studioReqSeqRef.current++
      studioAttachInFlightRef.current = false
      attemptedAttachRef.current = false
      lastAttachedAppKeyRef.current = null
      setIdleAttachAttempts(0)
      setSandboxCanvas(EMPTY_SANDBOX_CANVAS)
      return
    }
    void refreshSandboxCanvas({ attach: false })
  }, [authReady, liveAccount?.label, refreshSandboxCanvas])
  useEffect(() => {
    if (!authReady || !sandboxCanvas.running || !studioPreviewOpen) {
      attemptedAttachRef.current = false
      setIdleAttachAttempts(0)
      if (!sandboxCanvas.running) lastAttachedAppKeyRef.current = null
      return
    }
    if (attemptedAttachRef.current && lastAttachedAppKeyRef.current === studioAppKey) return
    attemptedAttachRef.current = true
    lastAttachedAppKeyRef.current = studioAppKey
    void refreshSandboxCanvas({ attach: true, force: true })
  }, [authReady, refreshSandboxCanvas, sandboxCanvas.running, studioAppKey, studioPreviewOpen])
  useRefreshOnSpend(refreshBalance, authReady)
  useEffect(() => {
    if (!authReady || typeof window === 'undefined' || typeof document === 'undefined') return
    const maybe = () => {
      if (Date.now() - lastRefreshRef.current >= 10_000) void refreshBalance()
      if (Date.now() - lastStudioProbeRef.current >= 15_000) {
        void refreshSandboxCanvas({ attach: false })
      }
    }
    const onVis = () => document.visibilityState === 'visible' && maybe()
    window.addEventListener('focus', maybe)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', maybe)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [authReady, refreshBalance, refreshSandboxCanvas])
  useEffect(() => {
    if (!authReady) return
    if (prevActiveRef.current && !chatActive) {
      setIdleAttachAttempts(0)
      void refreshBalance()
      void refreshSandboxCanvas({ attach: false })
    } else if (!prevActiveRef.current && chatActive) {
      setIdleAttachAttempts(0)
      void refreshSandboxCanvas({ attach: false })
    }
    prevActiveRef.current = chatActive
  }, [authReady, chatActive, refreshBalance, refreshSandboxCanvas])
  useEffect(() => {
    if (!authReady) return
    const plan = computeStudioPollPlan({
      running: sandboxCanvas.running,
      boardReady: sandboxCanvas.boardReady,
      studioUrl: sandboxCanvas.studioUrl,
      chatActive,
      studioPreviewOpen,
      idleAttachAttempts,
    })
    if (!plan.intervalMs) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refreshSandboxCanvas({ attach: plan.attach })
    }, plan.intervalMs)
    return () => clearInterval(timer)
  }, [
    authReady,
    chatActive,
    idleAttachAttempts,
    refreshSandboxCanvas,
    sandboxCanvas.boardReady,
    sandboxCanvas.running,
    sandboxCanvas.studioUrl,
    studioPreviewOpen,
  ])

  const loadEarlierMessages = useCallback(
    () => paginationStatus === 'CanLoadMore' && loadMore(HISTORY_PAGE_SIZE),
    [loadMore, paginationStatus],
  )
  const chat = useMemo<WorkspaceChatData>(
    () => ({
      messages: liveMessages,
      hasMoreMessages: Boolean(effectiveHistory?.hasMore),
      remainingEarlierCount: HISTORY_PAGE_SIZE,
      loadingEarlier: paginationStatus === 'LoadingMore',
      loadEarlierMessages,
      chatLoading: chatVisible && effectiveHistory === null,
    }),
    [chatVisible, effectiveHistory, liveMessages, loadEarlierMessages, paginationStatus],
  )

  return {
    isAuthenticated: true,
    isDemo: false,
    userLabel: liveAccount?.label ?? null,
    apps,
    appsLoading: liveApps === undefined,
    createApp: async (input) => String((await createAction(input)).appId),
    deleteApp: async (appId) => {
      if (appId.startsWith('sample_') || appId.startsWith('local_')) return
      await deleteAction({ appId: appId as Id<'apps'> })
    },
    updateAppVisibility: async (appId, visibility) => {
      if (appId.startsWith('sample_') || appId.startsWith('local_')) return
      await updateAction({ appId: appId as Id<'apps'>, visibility })
    },
    resumePreview: async (previewId) => {
      await resumePreviewAction({ previewId: previewId as Id<'previews'> })
    },
    activeAppPreviews,
    connections,
    connectionsLoaded: liveConnections !== undefined,
    connectProvider: (provider) => startFlow({ provider }),
    openCheckout: async (productId) => (await openPaymentCheckout({ productId }))?.url ?? null,
    refreshBalance,
    sandboxCanvas,
    refreshSandboxCanvas,
    chatActive,
    credits: balance?.credits ?? null,
    activePlan: balance?.plan ?? null,
    sendChatMessage: async (text, attachments = []) => {
      const trimmed = text.trim()
      if (!trimmed && !attachments.length) return { steered: false }
      return sendMutation({
        message: trimmed || undefined,
        attachments: attachments.length
          ? attachments.map(({ fileId, storageId, filename }) => ({
              fileId,
              ...(storageId && { storageId }),
              ...(filename && { filename }),
            }))
          : undefined,
        ...(activeLiveAppId && { metadata: { appId: String(activeLiveAppId) } }),
      })
    },
    stopChatMessage: async () => {
      await stopMutation({})
    },
    reportContent: async (messageId, excerpt) => {
      await submitFeedback({
        kind: 'feedback',
        source: 'human',
        message: `Reported AI response (${messageId}): ${excerpt.slice(0, 240)}`,
        context: 'ai-content-report',
      })
    },
    generateUploadUrl: (contentType) => uploadUrlMutation(contentType ? { contentType } : {}),
    chat,
  }
}

export { useConvexAuth }
