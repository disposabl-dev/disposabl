export const platformNames = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude plugin',
  'codex-plugin': 'Codex plugin',
}
export type Platform = keyof typeof platformNames
export const platforms = Object.keys(platformNames) as Platform[]
export const defaultPlatforms: Platform[] = ['web']
export type Project = {
  _id: string
  name: string
  slug: string
  platforms?: string[]
  manualStoreStatus?: Partial<Releases>
  githubOwner?: string
  githubRepoName?: string
  provisioning?: {
    status: 'pending' | 'running' | 'ready' | 'failed' | 'deleting' | 'deleteFailed'
    error?: string
  }
}

export type Preview = {
  _id: string
  previewSlug: string
  prNumber?: number
  status: 'pending' | 'published' | 'archived'
}

export type Deployment = {
  _id: string
  platform: string
  previewId?: string
  environment: 'preview' | 'production'
  status: 'building' | 'success' | 'failed' | 'error'
  commitSha: string
  type?: 'ota' | 'native'
  updatedAt: number
  url?: string
}

export type Store = 'ios' | 'android'
export type Stage = 'setup' | 'ready' | 'processing' | 'testing' | 'review' | 'changes' | 'live'
export type Releases = Record<Store, Stage>

export function webLink(value?: string) {
  if (!value) return
  try {
    const link = new URL(value)
    if (link.protocol === 'https:' && !link.username && !link.password) return link.href
  } catch {
    return
  }
}

export function deploymentsFor(rows: Deployment[], preview?: Preview) {
  return rows
    .filter((row) =>
      preview
        ? row.environment === 'preview' && row.previewId === preview._id
        : row.environment === 'production',
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function buildStatus(row: Deployment) {
  if (row.status === 'building') return { label: 'Building', tone: 'busy' }
  if (row.status === 'success') return { label: 'Ready', tone: 'good' }
  return { label: 'Failed', tone: 'bad' }
}

export function stageName(stage: Stage, store: Store) {
  return {
    setup: 'Set up',
    ready: 'Ready to test',
    processing: 'Processing',
    testing: store === 'ios' ? 'TestFlight' : 'Internal testing',
    review: 'In review',
    changes: 'Changes requested',
    live: 'Live',
  }[stage]
}
