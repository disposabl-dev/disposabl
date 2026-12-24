import { useAction, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../packages/backend/convex/_generated/api'
import type { Id } from '../../../packages/backend/convex/_generated/dataModel'
import { isEmbeddedFrame } from './urlSync'
import type {
  AppItem,
  AppPreviewItem,
  ChatAttachmentItem,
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

export const SAMPLE_PREVIEWS: Record<string, AppPreviewItem[]> = {
  sample_snowglobe: [
    {
      _id: 'prev_sg_1',
      previewSlug: 'pr-42-glass-refraction',
      branchId: 'feat/glass-refraction',
      status: 'published',
      _creationTime: NOW - 600_000,
      proofUrls: [],
      deployments: [
        {
          _id: 'dep_p1_web',
          platform: 'web',
          environment: 'preview',
          status: 'success',
          type: 'native',
          commitSha: '8f4c12a',
          url: 'https://pr-42.snowglobe-3d.disposabl.dev',
          updatedAt: NOW - 540_000,
        },
        {
          _id: 'dep_p1_ios',
          platform: 'ios',
          environment: 'preview',
          status: 'success',
          type: 'ota',
          commitSha: '8f4c12a',
          url: 'https://pr-42.snowglobe-3d.disposabl.dev/ios',
          updatedAt: NOW - 540_000,
        },
      ],
    },
    {
      _id: 'prev_sg_2',
      previewSlug: 'pr-39-gift-reveal',
      branchId: 'feat/gift-reveal',
      status: 'pending',
      _creationTime: NOW - 7_200_000,
      proofUrls: [],
      deployments: [
        {
          _id: 'dep_p2_web',
          platform: 'web',
          environment: 'preview',
          status: 'building',
          type: 'native',
          commitSha: '3b109de',
          updatedAt: NOW - 6_900_000,
        },
      ],
    },
  ],
  sample_neon_drift: [
    {
      _id: 'prev_nd_1',
      previewSlug: 'pr-14-haptic-drift',
      status: 'published',
      _creationTime: NOW - 14_400_000,
      proofUrls: [],
      deployments: [
        {
          _id: 'dep_nd_p1',
          platform: 'web',
          environment: 'preview',
          status: 'success',
          type: 'native',
          commitSha: 'a12e44c',
          url: 'https://pr-14.neon-drift.disposabl.dev',
          updatedAt: NOW - 14_000_000,
        },
      ],
    },
  ],
}

export const SAMPLE_MESSAGES: ChatMessageItem[] = [
  {
    id: 'demo-1',
    key: 'demo-1',
    order: 1,
    role: 'user',
    status: 'success',
    text: 'Create SnowGlobe 3D with Astra 6.3 — an interactive Christmas snow globe with WebGPU glass refraction and shareable gift reveal cards.',
    createdAt: NOW - 7_200_000,
    working: false,
    attachments: [],
    toolSteps: [],
  },
  {
    id: 'demo-2',
    key: 'demo-2',
    order: 2,
    role: 'assistant',
    status: 'success',
    text: 'Built **SnowGlobe 3D** for Web, iOS, Android, and macOS using **Astra 6.3** shaders with real-time snow physics, warm cabin lights, and gift reveal cards.',
    createdAt: NOW - 7_196_000,
    completedAt: NOW - 7_152_000,
    working: false,
    attachments: [],
    toolSteps: [
      {
        name: 'bash',
        command: 'disposabl apps create "SnowGlobe 3D"',
        state: 'output-available',
        exitCode: 0,
      },
      { name: 'bash', command: 'one verify', state: 'output-available', exitCode: 0 },
    ],
  },
  {
    id: 'demo-3',
    key: 'demo-3',
    order: 3,
    role: 'user',
    status: 'success',
    text: 'Add shake-to-swirl snow particles with haptic feedback on mobile.',
    createdAt: NOW - 3_600_000,
    working: false,
    attachments: [],
    toolSteps: [],
  },
  {
    id: 'demo-4',
    key: 'demo-4',
    order: 4,
    role: 'assistant',
    status: 'success',
    text: 'Added motion-reactive snow physics with native haptics and pushed an instant update to your iPhone and Android builds.',
    createdAt: NOW - 3_596_000,
    completedAt: NOW - 3_573_000,
    working: false,
    attachments: [],
    toolSteps: [
      { name: 'bash', command: 'one check && git push', state: 'output-available', exitCode: 0 },
    ],
  },
  {
    id: 'demo-5',
    key: 'demo-5',
    order: 5,
    role: 'user',
    status: 'success',
    text: 'Give it pure black OLED dark mode and a shareable 3D holiday card.',
    createdAt: NOW - 600_000,
    working: false,
    attachments: [],
    toolSteps: [],
  },
  {
    id: 'demo-6',
    key: 'demo-6',
    order: 6,
    role: 'assistant',
    status: 'success',
    text: 'Updated **SnowGlobe 3D** with true `#000000` OLED dark mode, crisp glass caustics, and native share sheets. Preview **pr-42** is live now.',
    createdAt: NOW - 596_000,
    completedAt: NOW - 526_000,
    working: false,
    attachments: [],
    toolSteps: [
      { name: 'bash', command: 'one verify --theme dark', state: 'output-available', exitCode: 0 },
      {
        name: 'bash',
        command: 'one updates publish',
        state: 'output-available',
        exitCode: 0,
      },
    ],
  },
  {
    id: 'demo-7',
    key: 'demo-7',
    order: 7,
    role: 'user',
    status: 'success',
    text: 'Also add a crisp speed-boost ring and night rain mode to Neon Drift.',
    createdAt: NOW - 180_000,
    working: false,
    attachments: [],
    toolSteps: [],
  },
  {
    id: 'demo-8',
    key: 'demo-8',
    order: 8,
    role: 'assistant',
    status: 'success',
    text: 'Added neon rain reflections and a dynamic speed-boost ring to **Neon Drift** (`SnowGlobe 3D` stays untouched) and queued the instant Android update.',
    createdAt: NOW - 176_000,
    completedAt: NOW - 161_000,
    working: false,
    attachments: [],
    toolSteps: [
      { name: 'bash', command: 'one check && one test', state: 'output-available', exitCode: 0 },
    ],
  },
]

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
  resolveDownloadUrl: (appId: string, url: string) => Promise<string>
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

/**
 * Offline / Guest Demo backend hook (calls ZERO convex/react hooks — 100% safe without ConvexProvider).
 */
export function useOfflineWorkspaceData(selectedAppSlug: string | null): WorkspaceBackendData {
  const [localApps, setLocalApps] = useState<AppItem[]>(SAMPLE_APPS)
  const [visibleLimit, setVisibleLimit] = useState(5)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [localMessages, setLocalMessages] = useState<ChatMessageItem[]>(SAMPLE_MESSAGES)
  const [localActive, setLocalActive] = useState(false)
  const pendingReplyRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const activeAppId = useMemo(() => {
    const found = selectedAppSlug ? localApps.find((a) => a.slug === selectedAppSlug) : null
    return (found ?? localApps[0])?._id ?? null
  }, [localApps, selectedAppSlug])

  const activeAppPreviews = useMemo<AppPreviewItem[]>(() => {
    if (!activeAppId) return []
    return SAMPLE_PREVIEWS[activeAppId] ?? []
  }, [activeAppId])

  const createApp = useCallback(
    async (input: {
      name: string
      platforms: PlatformKey[]
      features: Array<'authentication'>
    }) => {
      const slug =
        input.name
          .toLowerCase()
          .match(/[a-z0-9]+/g)
          ?.join('-') || 'new-app'
      const now = Date.now()
      const next: AppItem = {
        _id: `local_${now}`,
        name: input.name.trim(),
        slug,
        platforms: input.platforms,
        features: input.features,
        githubOwner: 'disposabl',
        githubRepoName: slug,
        _creationTime: now,
        activePreviewCount: 0,
        lastActivityAt: now,
        deployments: [
          {
            _id: `dep_${now}`,
            platform: 'web',
            environment: 'production',
            status: 'building',
            type: 'native',
            commitSha: 'initial',
            updatedAt: now,
          },
        ],
      }
      setLocalApps((prev) => [next, ...prev])
      return next._id
    },
    [],
  )

  const deleteApp = useCallback(async (appId: string) => {
    setLocalApps((prev) => prev.filter((a) => a._id !== appId))
  }, [])

  const connections = useMemo<ConnectionsState>(
    () => ({
      github: { owner: 'disposabl', login: 'creator' },
      convex: { teamSlug: 'disposabl' },
      apple: false,
      play: false,
    }),
    [],
  )

  const connectProvider = useCallback(async () => null, [])
  const openCheckout = useCallback(async () => null, [])
  const refreshBalance = useCallback(async () => {}, [])

  const messages = useMemo(() => localMessages.slice(-visibleLimit), [localMessages, visibleLimit])
  const hasMoreMessages = localMessages.length > visibleLimit
  const remainingEarlierCount = Math.min(5, Math.max(0, localMessages.length - visibleLimit))

  const loadEarlierMessages = useCallback(() => {
    if (!hasMoreMessages || loadingEarlier) return
    setLoadingEarlier(true)
    setVisibleLimit((prev) => prev + 5)
    setTimeout(() => setLoadingEarlier(false), 200)
  }, [hasMoreMessages, loadingEarlier])

  const sendChatMessage = useCallback(
    async (text: string, attachments: SendAttachmentInput[] = []) => {
      const trimmed = text.trim()
      if (!trimmed && attachments.length === 0) return { steered: false }
      const now = Date.now()
      const nextOrder = (localMessages[localMessages.length - 1]?.order ?? 0) + 1
      const userAttachments: ChatAttachmentItem[] = attachments.map((a) => ({
        kind: a.kind ?? 'file',
        url: a.previewUrl ?? '',
        filename: a.filename ?? 'Attachment',
      }))
      const steered = localActive
      const userMsg: ChatMessageItem = {
        id: `local-u-${now}`,
        key: `local-u-${now}`,
        order: nextOrder,
        role: 'user',
        status: 'success',
        text: trimmed,
        createdAt: now,
        working: false,
        steered,
        attachments: userAttachments,
        toolSteps: [],
      }
      setLocalMessages((prev) => [...prev, userMsg])
      setLocalActive(true)
      if (pendingReplyRef.current) clearTimeout(pendingReplyRef.current)
      pendingReplyRef.current = setTimeout(() => {
        pendingReplyRef.current = null
        setLocalMessages((prev) => [
          ...prev,
          {
            id: `local-a-${now + 1}`,
            key: `local-a-${now + 1}`,
            order: nextOrder + 1,
            role: 'assistant',
            status: 'success',
            text: `Got it — queued **"${trimmed.slice(0, 64)}"**. Sign in to run live cloud builds and instant updates across Web, iOS, Android, and macOS.`,
            createdAt: Date.now(),
            working: false,
            attachments: [],
            toolSteps: [
              {
                name: 'bash',
                command: 'one check && one verify',
                state: 'output-available',
                exitCode: 0,
              },
            ],
          },
        ])
        setLocalActive(false)
      }, 750)
      return { steered }
    },
    [localActive, localMessages],
  )

  const stopChatMessage = useCallback(async () => {
    if (pendingReplyRef.current) {
      clearTimeout(pendingReplyRef.current)
      pendingReplyRef.current = null
    }
    setLocalActive(false)
  }, [])

  const reportContent = useCallback(async () => {}, [])

  const generateUploadUrl = useCallback(async () => null, [])
  const resolveDownloadUrl = useCallback(async (_appId: string, url: string) => url, [])

  const chat = useMemo<WorkspaceChatData>(
    () => ({
      messages,
      hasMoreMessages,
      remainingEarlierCount,
      loadingEarlier,
      loadEarlierMessages,
      chatLoading: false,
    }),
    [hasMoreMessages, loadEarlierMessages, loadingEarlier, messages, remainingEarlierCount],
  )

  return useMemo(
    () => ({
      isAuthenticated: false,
      isDemo: true,
      userLabel: null,
      apps: localApps,
      appsLoading: false,
      createApp,
      deleteApp,
      activeAppPreviews,
      connections,
      connectionsLoaded: true,
      connectProvider,
      openCheckout,
      refreshBalance,
      chatActive: localActive,
      credits: 750,
      activePlan: 'credits_500_monthly',
      sendChatMessage,
      stopChatMessage,
      reportContent,
      generateUploadUrl,
      resolveDownloadUrl,
      chat,
    }),
    [
      activeAppPreviews,
      chat,
      connectProvider,
      connections,
      createApp,
      deleteApp,
      generateUploadUrl,
      localActive,
      localApps,
      openCheckout,
      refreshBalance,
      reportContent,
      resolveDownloadUrl,
      sendChatMessage,
      stopChatMessage,
    ],
  )
}

/**
 * Live Convex backend hook (ONLY mount when authenticated inside a confirmed ConvexProvider!).
 */
export function useLiveWorkspaceData(
  selectedAppSlug: string | null,
  options: { chatVisible?: boolean; previewsVisible?: boolean } = {},
): WorkspaceBackendData {
  const { chatVisible = true, previewsVisible = true } = options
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
  const getFileAction = useAction(api.files.getFile)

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
    try {
      const next = await fetchPaymentStatus({})
      if (next) {
        setLiveBalance({ credits: next.credits, plan: next.plan })
      }
    } catch {
      // Keep last known balance on transient network error.
    }
  }, [fetchPaymentStatus])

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

  const resolveDownloadUrl = useCallback(
    async (appId: string, url: string) => {
      if (!url.includes('/download?file=')) return url
      try {
        const parsed = new URL(url)
        const fileId = parsed.searchParams.get('file')
        if (!fileId) return url
        return await getFileAction({ fileId, appId: parsed.searchParams.get('app') ?? appId })
      } catch {
        return url
      }
    },
    [getFileAction],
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
      resolveDownloadUrl,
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
      resolveDownloadUrl,
      sendChatMessage,
      stopChatMessage,
    ],
  )
}

export { useConvexAuth }
