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

export type AppVisibility = 'private' | 'unlisted' | 'public'
export type AppMemberRole = 'read' | 'write'
export type AppAccessLevel = 'owner' | 'write' | 'read'

export type AppMemberItem = {
  memberId: string
  appId: string
  email: string
  role: AppMemberRole
  invitedAt: number
}

export type AppItem = {
  _id: string
  name: string
  slug: string
  packageName?: string
  iconUrl?: string
  url?: string
  platforms: PlatformKey[]
  features?: Array<'authentication'>
  githubOwner?: string
  githubRepoName?: string
  visibility: AppVisibility
  access?: AppAccessLevel
  _creationTime: number
  deployments: AppDeployment[]
  activePreviewCount: number
  lastActivityAt: number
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
  producer?: 'agent-peach' | 'agent-web' | 'dev-local' | 'ci-smoke'
  confidenceScore?: number
  mergeTier?: 'auto_merge' | 'auto_fix' | 'human_review'
  verdict?: 'held' | 'broken' | 'needs_human' | 'unverified'
  checks?: {
    checkErrors?: number
    verifyPassed?: number
    verifyFailed?: number
    overflows?: number
    slowFramePct?: number
    consoleErrors?: number
    propertyTestsPassed?: number
    propertyTestsFailed?: number
    designScore?: number
    p0Count?: number
    p1Count?: number
    assertionsPassed?: number
    assertionsFailed?: number
  }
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
  apple: boolean
  play: boolean
  appleAuth?: boolean
  googleAuth?: boolean
  apns?: boolean
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000))
  if (diffSec < 60) return 'now'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d`
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rem = s % 60
  if (m < 60) return `${m}m${rem < 10 ? '0' : ''}${rem}s`
  const h = Math.floor(m / 60)
  const remM = m % 60
  return `${h}h${remM < 10 ? '0' : ''}${remM}m`
}

export function computeElapsedSeconds(startedAt: number, now = Date.now()): number {
  if (!Number.isFinite(startedAt) || startedAt <= 0) return 1
  return Math.max(1, Math.floor((now - startedAt) / 1000))
}

export function roundCredits(credits: number): number {
  if (!Number.isFinite(credits) || credits <= 0) return 0
  return Math.round(credits)
}

export function formatCredits(credits: number): string {
  return roundCredits(credits).toLocaleString()
}

export function appHealth(deployments: AppDeployment[]): 'live' | 'building' | 'error' | 'pending' {
  if (deployments.some((d) => d.status === 'error' || d.status === 'failed')) return 'error'
  if (deployments.some((d) => d.status === 'building' || d.status === 'pending')) return 'building'
  if (deployments.some((d) => d.status === 'success')) return 'live'
  return 'pending'
}

const ACRONYMS: Record<string, string> = {
  oled: 'OLED',
  ios: 'iOS',
  macos: 'macOS',
  api: 'API',
  mcp: 'MCP',
  qr: 'QR',
  ui: 'UI',
  ux: 'UX',
  ai: 'AI',
  ota: 'OTA',
  usb: 'USB',
  wifi: 'WiFi',
}

export function humanizePreviewSlug(slug: string): string {
  const cleaned = slug
    .replace(/^pr-?\d+-?/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  if (!cleaned) return slug
  return cleaned
    .split(/\s+/)
    .map((word) => {
      const special = ACRONYMS[word.toLowerCase()]
      if (special) return special
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}
