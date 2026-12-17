import type {
  ChangelogDay,
  ChangelogEntry,
  ChangelogPlatform,
  FullChangelogCommit,
  FullChangelogDay,
} from './types'

const LABELS: Record<ChangelogPlatform, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'Mac',
  linux: 'Linux',
  windows: 'Windows',
  api: 'API',
  mcp: 'MCP',
  cli: 'CLI',
  'typescript-sdk': 'SDK',
  'claude-plugin': 'Claude Plugin',
  'codex-plugin': 'Codex Plugin',
  general: 'All platforms',
}

export function platformLabel(platform: ChangelogPlatform): string {
  return LABELS[platform] ?? platform
}

export interface FilteredChangelogDay {
  day: ChangelogDay
  entries: ChangelogEntry[]
}

export function filterChangelogDays(
  days: readonly ChangelogDay[],
  selectedPlatform: string,
  rawQuery: string,
  includeTechnical = false,
): FilteredChangelogDay[] {
  const query = rawQuery.trim().toLowerCase()
  const result: FilteredChangelogDay[] = []

  for (const day of days) {
    const entries = day.entries.filter((entry) => {
      if (!includeTechnical && entry.technical) return false
      if (selectedPlatform) {
        const appliesToSelected =
          entry.platforms.includes(selectedPlatform as ChangelogPlatform) ||
          entry.platforms.includes('general')
        if (!appliesToSelected) return false
      }
      if (!query) return true
      if (entry.title.toLowerCase().includes(query)) return true
      if (entry.summary?.toLowerCase().includes(query)) return true
      if (entry.bullets.some((bullet) => bullet.toLowerCase().includes(query))) return true
      return entry.platforms.some(
        (platform) =>
          platform.toLowerCase().includes(query) ||
          platformLabel(platform).toLowerCase().includes(query),
      )
    })
    if (entries.length) result.push({ day, entries })
  }

  return result
}

export interface FilteredFullDay {
  day: FullChangelogDay
  commits: FullChangelogCommit[]
  entries: ChangelogEntry[]
}

export function filterFullChangelogDays(
  days: readonly FullChangelogDay[],
  selectedPlatform: string,
  selectedType: string,
  rawQuery: string,
): FilteredFullDay[] {
  const query = rawQuery.trim().toLowerCase()
  const result: FilteredFullDay[] = []

  for (const day of days) {
    const commits = selectedPlatform
      ? []
      : day.commits.filter((commit) => {
          if (selectedType && commit.type !== selectedType) return false
          if (!query) return true
          return (
            commit.hash.toLowerCase().includes(query) ||
            commit.subject.toLowerCase().includes(query) ||
            (commit.scope?.toLowerCase().includes(query) ?? false) ||
            (commit.body?.some((line) => line.toLowerCase().includes(query)) ?? false)
          )
        })
    const entries = selectedType
      ? []
      : day.entries.filter((entry) => {
          if (selectedPlatform) {
            const appliesToSelected =
              entry.platforms.includes(selectedPlatform as ChangelogPlatform) ||
              entry.platforms.includes('general')
            if (!appliesToSelected) return false
          }
          if (!query) return true
          return (
            entry.title.toLowerCase().includes(query) ||
            (entry.summary?.toLowerCase().includes(query) ?? false) ||
            entry.bullets.some((bullet) => bullet.toLowerCase().includes(query)) ||
            entry.platforms.some(
              (platform) =>
                platform.toLowerCase().includes(query) ||
                platformLabel(platform).toLowerCase().includes(query),
            )
          )
        })
    if (commits.length || entries.length) result.push({ day, commits, entries })
  }

  return result
}

export type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'strong'; value: string }
  | { kind: 'link'; label: string; href: string }

function isSafeHref(href: string): boolean {
  const trimmed = href.trim()
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    (trimmed.startsWith('/') && !trimmed.startsWith('//'))
  )
}

export function parseInlineMarkdown(input: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'text', value: input.slice(lastIndex, match.index) })
    }
    if (match[1] !== undefined) {
      tokens.push({ kind: 'code', value: match[1] })
    } else if (match[2] !== undefined) {
      tokens.push({ kind: 'strong', value: match[2] })
    } else if (match[3] !== undefined && match[4] !== undefined && isSafeHref(match[4])) {
      tokens.push({ kind: 'link', label: match[3], href: match[4].trim() })
    } else {
      tokens.push({ kind: 'text', value: match[0] })
    }
    lastIndex = pattern.lastIndex
  }

  if (lastIndex < input.length) {
    tokens.push({ kind: 'text', value: input.slice(lastIndex) })
  }
  return tokens
}
