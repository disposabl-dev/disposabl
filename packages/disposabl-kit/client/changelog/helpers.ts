import type {
  ChangelogDay,
  ChangelogDocument,
  ChangelogEntry,
  ChangelogPlatform,
  FullChangelogCommit,
  FullChangelogDay,
  FullChangelogDocument,
} from './types'

export const CHANGELOG_PLATFORMS: readonly ChangelogPlatform[] = [
  'web',
  'ios',
  'android',
  'macos',
  'linux',
  'windows',
  'api',
  'mcp',
  'cli',
  'typescript-sdk',
  'claude-plugin',
  'codex-plugin',
  'general',
]

export const DEVELOPER_PLATFORMS = new Set<ChangelogPlatform>([
  'api',
  'mcp',
  'cli',
  'typescript-sdk',
  'claude-plugin',
  'codex-plugin',
])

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

const ALIASES: Record<string, ChangelogPlatform> = {
  web: 'web',
  website: 'web',
  ios: 'ios',
  iphone: 'ios',
  ipad: 'ios',
  android: 'android',
  macos: 'macos',
  mac: 'macos',
  osx: 'macos',
  linux: 'linux',
  windows: 'windows',
  win: 'windows',
  api: 'api',
  rest: 'api',
  mcp: 'mcp',
  cli: 'cli',
  'typescript-sdk': 'typescript-sdk',
  sdk: 'typescript-sdk',
  'ts-sdk': 'typescript-sdk',
  'claude-plugin': 'claude-plugin',
  claude: 'claude-plugin',
  'codex-plugin': 'codex-plugin',
  codex: 'codex-plugin',
  general: 'general',
  all: 'general',
}

export function platformLabel(platform: ChangelogPlatform): string {
  return LABELS[platform] ?? platform
}

export function normalizeChangelogPlatform(raw: string): ChangelogPlatform | null {
  return ALIASES[raw.trim().toLowerCase().replace(/[\s_]+/g, '-')] ?? null
}

function matchesEntry(entry: ChangelogEntry, selectedPlatform: string, query: string): boolean {
  if (
    selectedPlatform &&
    !entry.platforms.includes(selectedPlatform as ChangelogPlatform) &&
    !entry.platforms.includes('general')
  ) {
    return false
  }
  if (!query) return true
  return (
    entry.title.toLowerCase().includes(query) ||
    (entry.summary?.toLowerCase().includes(query) ?? false) ||
    entry.bullets.some((b) => b.toLowerCase().includes(query)) ||
    entry.platforms.some(
      (p) => p.toLowerCase().includes(query) || platformLabel(p).toLowerCase().includes(query),
    )
  )
}

export function filterChangelogDays(
  days: readonly ChangelogDay[],
  selectedPlatform: string,
  rawQuery: string,
  includeTechnical = false,
): Array<{ day: ChangelogDay; entries: ChangelogEntry[] }> {
  const query = rawQuery.trim().toLowerCase()
  const out: Array<{ day: ChangelogDay; entries: ChangelogEntry[] }> = []
  for (const day of days) {
    const entries = day.entries.filter(
      (e) => (includeTechnical || !e.technical) && matchesEntry(e, selectedPlatform, query),
    )
    if (entries.length) out.push({ day, entries })
  }
  return out
}

export function filterFullChangelogDays(
  days: readonly FullChangelogDay[],
  selectedPlatform: string,
  selectedType: string,
  rawQuery: string,
): Array<{ day: FullChangelogDay; commits: FullChangelogCommit[]; entries: ChangelogEntry[] }> {
  const query = rawQuery.trim().toLowerCase()
  const out: Array<{
    day: FullChangelogDay
    commits: FullChangelogCommit[]
    entries: ChangelogEntry[]
  }> = []
  for (const day of days) {
    const commits = selectedPlatform
      ? []
      : day.commits.filter((c) => {
          if (selectedType && c.type !== selectedType) return false
          if (!query) return true
          return (
            c.hash.toLowerCase().includes(query) ||
            c.subject.toLowerCase().includes(query) ||
            (c.scope?.toLowerCase().includes(query) ?? false) ||
            (c.body?.some((l) => l.toLowerCase().includes(query)) ?? false)
          )
        })
    const entries = selectedType
      ? []
      : day.entries.filter((e) => matchesEntry(e, selectedPlatform, query))
    if (commits.length || entries.length) out.push({ day, commits, entries })
  }
  return out
}

function renderEntryMd(entry: ChangelogEntry, heading: string): string[] {
  const out: string[] = []
  const visible = entry.platforms.filter((p) => p !== 'general')
  const labelList = visible.map(platformLabel).join(', ')
  if (entry.title) out.push(`${heading} ${entry.title}${labelList ? ` (${labelList})` : ''}`, '')
  else if (labelList) out.push(`${heading} ${labelList}`, '')
  if (entry.summary) out.push(entry.summary, '')
  if (entry.bullets.length) {
    for (const bullet of entry.bullets) out.push(`- ${bullet}`)
    out.push('')
  }
  return out
}

export function formatChangelogDayMd(appName: string, day: ChangelogDay): string {
  return (
    [`# ${appName} — ${day.label}`, '', ...day.entries.flatMap((e) => renderEntryMd(e, '##'))]
      .join('\n')
      .trimEnd() + '\n'
  )
}

export function formatChangelogMd(doc: ChangelogDocument): string {
  const lines = [
    `# ${doc.appName} — What's new`,
    '',
    ...(doc.days.length
      ? doc.days.flatMap((d) => [
          `## ${d.label}`,
          '',
          ...d.entries.flatMap((e) => renderEntryMd(e, '###')),
        ])
      : ['No updates published yet.', '']),
  ]
  return lines.join('\n').trimEnd() + '\n'
}

export function formatFullChangelogDayMd(appName: string, day: FullChangelogDay): string {
  const lines = [`# ${appName} Full Changelog — ${day.label}`, '']
  if (day.entries.length) {
    lines.push('## Highlights', '', ...day.entries.flatMap((e) => renderEntryMd(e, '###')))
  }
  if (day.commits.length) {
    lines.push('## Commits', '', ...day.commits.map((c) => `- \`${c.hash}\` ${c.subject}`), '')
  }
  return lines.join('\n').trimEnd() + '\n'
}

export function formatFullChangelogMd(doc: FullChangelogDocument): string {
  const lines = [
    `# ${doc.appName} Full Changelog`,
    '',
    `Deterministic log of repository changes (${doc.totalCommits} ${doc.totalCommits === 1 ? 'commit' : 'commits'}). Human-readable updates: \`/changelog\`.`,
    '',
  ]
  if (!doc.days.length) {
    lines.push('No repository changes recorded yet.', '')
  } else {
    for (const day of doc.days) {
      lines.push(`## ${day.label}`, '')
      for (const entry of day.entries) lines.push(...renderEntryMd(entry, '###'))
      if (day.commits.length) {
        for (const c of day.commits) lines.push(`- \`${c.hash}\` ${c.subject}`)
        lines.push('')
      }
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}

export type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'strong'; value: string }
  | { kind: 'link'; label: string; href: string }

function isSafeHref(href: string): boolean {
  const t = href.trim()
  return t.startsWith('https://') || t.startsWith('http://') || (t.startsWith('/') && !t.startsWith('//'))
}

export function parseInlineMarkdown(input: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = pattern.exec(input)) !== null) {
    if (m.index > last) tokens.push({ kind: 'text', value: input.slice(last, m.index) })
    if (m[1] !== undefined) tokens.push({ kind: 'code', value: m[1] })
    else if (m[2] !== undefined) tokens.push({ kind: 'strong', value: m[2] })
    else if (m[3] !== undefined && m[4] !== undefined && isSafeHref(m[4])) {
      tokens.push({ kind: 'link', label: m[3], href: m[4].trim() })
    } else tokens.push({ kind: 'text', value: m[0] })
    last = pattern.lastIndex
  }
  if (last < input.length) tokens.push({ kind: 'text', value: input.slice(last) })
  return tokens
}
