export type ChangelogPlatform =
  | 'web' | 'ios' | 'android' | 'macos' | 'linux' | 'windows'
  | 'api' | 'mcp' | 'cli' | 'typescript-sdk' | 'claude-plugin' | 'codex-plugin'
  | 'general'

export interface ChangelogEntry<Body = unknown> {
  title: string
  summary?: string
  bullets: string[]
  platforms: ChangelogPlatform[]
  technical: boolean
  body?: Body
}

export interface ChangelogDay<Body = unknown> {
  date: string
  label: string
  entries: ChangelogEntry<Body>[]
  platforms: ChangelogPlatform[]
}

export interface ChangelogPlatformOption {
  platform: ChangelogPlatform
  label: string
  technical: boolean
}

export interface ChangelogDocument<Body = unknown> {
  appName: string
  platforms: ChangelogPlatformOption[]
  days: ChangelogDay<Body>[]
  totalEntries: number
}

export interface FullChangelogCommit {
  hash: string
  date: string
  subject: string
  type: string
  scope?: string
  pr?: number
  body?: string[]
}

export interface FullChangelogDay<Body = unknown> {
  date: string
  label: string
  commits: FullChangelogCommit[]
  entries: ChangelogEntry<Body>[]
}

export interface FullChangelogDocument<Body = unknown> {
  appName: string
  latestHash?: string
  latestDate?: string
  totalCommits: number
  types: string[]
  days: FullChangelogDay<Body>[]
}
