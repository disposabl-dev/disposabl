export type ChangelogPlatform =
  | 'web'
  | 'ios'
  | 'android'
  | 'macos'
  | 'linux'
  | 'windows'
  | 'api'
  | 'mcp'
  | 'cli'
  | 'typescript-sdk'
  | 'claude-plugin'
  | 'codex-plugin'
  | 'general'

export interface ChangelogEntry {
  title: string
  summary?: string
  bullets: string[]
  platforms: ChangelogPlatform[]
  technical: boolean
}

export interface ChangelogDay {
  date: string
  label: string
  entries: ChangelogEntry[]
  platforms: ChangelogPlatform[]
  markdown: string
}

export interface ChangelogPlatformOption {
  platform: ChangelogPlatform
  label: string
  technical: boolean
}

export interface ChangelogDocument {
  appName: string
  platforms: ChangelogPlatformOption[]
  days: ChangelogDay[]
  totalEntries: number
  markdown: string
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

export interface FullChangelogDay {
  date: string
  label: string
  commits: FullChangelogCommit[]
  entries: ChangelogEntry[]
  markdown: string
}

export interface FullChangelogDocument {
  appName: string
  latestHash?: string
  latestDate?: string
  totalCommits: number
  types: string[]
  days: FullChangelogDay[]
  markdown: string
}
