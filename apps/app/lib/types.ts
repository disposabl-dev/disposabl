export type TabId = 'chat' | 'apps' | 'guides'
export type PlatformKey =
  | 'web'
  | 'android'
  | 'ios'
  | 'macos'
  | 'api'
  | 'mcp'
  | 'cli'
  | 'sdk'
  | 'claude-plugin'
  | 'codex-plugin'
export type DeploymentStatus = 'pending' | 'building' | 'success' | 'error' | 'skipped' | 'failed'
export type DeploymentType = 'ota' | 'native'
export type AppVisibility = 'private' | 'unlisted' | 'public'
export type AppMemberRole = 'read' | 'write'
export type AppAccessLevel = 'owner' | 'write' | 'read'

export type AppDeployment = {
  _id: string
  platform: PlatformKey
  environment: 'preview' | 'production'
  status: DeploymentStatus
  type: DeploymentType
  commitSha: string
  url?: string
  errorMessage?: string
  updatedAt: number
  artifacts?: Array<{ fileId: string; name: string; url?: string }>
}

export type AppFeatureKey = 'authentication' | 'payments' | 'notifications' | 'analytics'
export type AppItem = {
  _id: string
  name: string
  slug: string
  packageName?: string
  iconUrl?: string
  url?: string
  customDomain?: string
  platforms: PlatformKey[]
  features?: Array<AppFeatureKey>
  githubOwner?: string
  githubRepoName?: string
  visibility: AppVisibility
  access?: AppAccessLevel
  _creationTime: number
  deployments: AppDeployment[]
  activePreviewCount: number
  lastActivityAt: number
}

export type SandboxCanvasState = {
  running: boolean
  boardReady: boolean
  boardStarting: boolean
  studioUrl: string | null
  appId: string | null
  state: string
  loading: boolean
}

export function resolveAppLiveUrl(
  app: Pick<AppItem, 'customDomain' | 'deployments' | 'url'>,
): string | undefined {
  const domain = app.customDomain?.trim()
  if (domain) return `https://${domain}`
  const webDep =
    app.deployments.find((d) => d.platform === 'web' && d.status === 'success' && d.url) ??
    app.deployments.find((d) => d.platform === 'web' && d.url)
  return webDep?.url ?? app.url
}

export type AppPreviewProof = {
  storageId: string
  url: string
  contentType?: string
  label?: string
  device?: string
  stage?: 'before' | 'after'
}

export type AppPreviewVerification = {
  summary?: string
  baseRef?: string
  baseSha?: string
  commitSha?: string
  producer?: 'agent-web' | 'dev-local' | 'ci-smoke'
  confidenceScore?: number
  mergeTier?: 'auto_merge' | 'auto_fix' | 'human_review'
  verdict?: 'held' | 'broken' | 'needs_human' | 'unverified'
  checks?: Partial<
    Record<
      | 'checkErrors'
      | 'verifyPassed'
      | 'verifyFailed'
      | 'overflows'
      | 'slowFramePct'
      | 'consoleErrors'
      | 'propertyTestsPassed'
      | 'propertyTestsFailed'
      | 'designScore'
      | 'p0Count'
      | 'p1Count'
      | 'assertionsPassed'
      | 'assertionsFailed',
      number
    >
  >
  updatedAt: number
}

export type AppPreviewItem = {
  _id: string
  previewSlug: string
  branchId?: string
  url?: string
  status: 'pending' | 'published' | 'archived'
  archivedAt?: number
  _creationTime: number
  deployments: AppDeployment[]
  proofUrls: AppPreviewProof[]
  verification?: AppPreviewVerification
}

export type ChatAttachmentItem = {
  kind: 'image' | 'video' | 'file'
  url: string
  filename: string
  mediaType?: string
}
export type ChatToolStep = {
  id?: string
  name: string
  command: string
  state: string
  exitCode?: number
}

export type ChatMessageItem = {
  id: string
  key: string
  order: number
  role: 'user' | 'assistant'
  status: string
  text: string
  createdAt: number
  completedAt?: number
  working: boolean
  steered?: boolean
  attachments: ChatAttachmentItem[]
  toolSteps: ChatToolStep[]
}

export type ConnectionsState = {
  github: { owner: string; login: string } | null
  convex: { teamSlug: string } | null
  googleCloud?: { email: string } | null
  posthog?: {
    organizationName: string
    region: 'us' | 'eu'
    email?: string
    connectedAt?: number
  } | null
  apple: boolean
  play: boolean
  appleAuth?: boolean
  googleAuth?: boolean
  apns?: boolean
}

export function formatRelativeTime(timestamp: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (sec < 60) return 'now'
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  if (sec < 86_400) return `${Math.floor(sec / 3600)}h`
  if (sec < 2_592_000) return `${Math.floor(sec / 86_400)}d`
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60
    ? `${m}m${String(s % 60).padStart(2, '0')}s`
    : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

export const computeElapsedSeconds = (startedAt: number, now = Date.now()) =>
  Number.isFinite(startedAt) && startedAt > 0
    ? Math.max(1, Math.floor((now - startedAt) / 1000))
    : 1

export function appHealth(deployments: AppDeployment[]): 'live' | 'building' | 'error' | 'pending' {
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'building'
  return deployments.some((d) => d.status === 'success') ? 'live' : 'pending'
}

const ACRONYMS = Object.fromEntries(
  'OLED iOS macOS API MCP QR UI UX AI OTA USB WiFi'.split(' ').map((w) => [w.toLowerCase(), w]),
)

export function humanizePreviewSlug(slug: string): string {
  const cleaned = slug
    .replace(/^pr-?\d+-?/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  return cleaned
    ? cleaned
        .split(/\s+/)
        .map((w) => ACRONYMS[w.toLowerCase()] ?? w[0]!.toUpperCase() + w.slice(1))
        .join(' ')
    : slug
}
