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

export interface ChangelogItem {
  title: string
  bullets: string[]
}

export interface ChangelogPlatformGroup {
  platform: ChangelogPlatform
  label: string
  items: ChangelogItem[]
  changeCount: number
}

export interface ChangelogDay {
  date: string
  label: string
  platforms: ChangelogPlatformGroup[]
  changeCount: number
  markdown: string
}

export interface ChangelogPlatformSummary {
  platform: ChangelogPlatform
  label: string
  count: number
}

export interface ChangelogDocument {
  appName: string
  platforms: ChangelogPlatformSummary[]
  days: ChangelogDay[]
  totalChanges: number
  markdown: string
}
