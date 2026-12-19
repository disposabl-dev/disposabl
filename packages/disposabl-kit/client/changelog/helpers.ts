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
  'web', 'ios', 'android', 'macos', 'linux', 'windows',
  'api', 'mcp', 'cli', 'typescript-sdk', 'claude-plugin', 'codex-plugin', 'general',
]

export const DEVELOPER_PLATFORMS = new Set<ChangelogPlatform>([
  'api', 'mcp', 'cli', 'typescript-sdk', 'claude-plugin', 'codex-plugin',
])

const LABELS: Record<ChangelogPlatform, string> = {
  web: 'Web', ios: 'iOS', android: 'Android', macos: 'Mac', linux: 'Linux', windows: 'Windows',
  api: 'API', mcp: 'MCP', cli: 'CLI', 'typescript-sdk': 'SDK',
  'claude-plugin': 'Claude Plugin', 'codex-plugin': 'Codex Plugin', general: 'All platforms',
}

const ALIASES: Record<string, ChangelogPlatform> = {
  web: 'web', website: 'web', ios: 'ios', iphone: 'ios', ipad: 'ios', android: 'android',
  macos: 'macos', mac: 'macos', osx: 'macos', linux: 'linux', windows: 'windows', win: 'windows',
  api: 'api', rest: 'api', mcp: 'mcp', cli: 'cli',
  'typescript-sdk': 'typescript-sdk', sdk: 'typescript-sdk', 'ts-sdk': 'typescript-sdk',
  'claude-plugin': 'claude-plugin', claude: 'claude-plugin',
  'codex-plugin': 'codex-plugin', codex: 'codex-plugin', general: 'general', all: 'general',
}

export const platformLabel = (p: ChangelogPlatform) => LABELS[p] ?? p
export const normalizeChangelogPlatform = (raw: string): ChangelogPlatform | null =>
  ALIASES[raw.trim().toLowerCase().replace(/[\s_]+/g, '-')] ?? null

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
    entry.platforms.some((p) => p.includes(query) || platformLabel(p).toLowerCase().includes(query))
  )
}

export function filterChangelogDays<Body>(
  days: readonly ChangelogDay<Body>[],
  selectedPlatform: string,
  rawQuery: string,
  includeTechnical = false,
): Array<{ day: ChangelogDay<Body>; entries: ChangelogEntry<Body>[] }> {
  const query = rawQuery.trim().toLowerCase()
  const out: Array<{ day: ChangelogDay<Body>; entries: ChangelogEntry<Body>[] }> = []
  for (const day of days) {
    const entries = day.entries.filter(
      (e) => (includeTechnical || !e.technical) && matchesEntry(e, selectedPlatform, query),
    )
    if (entries.length) out.push({ day, entries })
  }
  return out
}

export function filterFullChangelogDays<Body>(
  days: readonly FullChangelogDay<Body>[],
  selectedPlatform: string,
  selectedType: string,
  rawQuery: string,
): Array<{ day: FullChangelogDay<Body>; commits: FullChangelogCommit[]; entries: ChangelogEntry<Body>[] }> {
  const query = rawQuery.trim().toLowerCase()
  const out: Array<{ day: FullChangelogDay<Body>; commits: FullChangelogCommit[]; entries: ChangelogEntry<Body>[] }> = []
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
    const entries = selectedType ? [] : day.entries.filter((e) => matchesEntry(e, selectedPlatform, query))
    if (commits.length || entries.length) out.push({ day, commits, entries })
  }
  return out
}

export function entryBodyMarkdown(entry: Pick<ChangelogEntry, 'summary' | 'bullets'>): string {
  const parts: string[] = []
  if (entry.summary) parts.push(entry.summary)
  if (entry.bullets.length) parts.push(entry.bullets.map((b) => `- ${b}`).join('\n'))
  return parts.join('\n\n')
}

function renderEntryMd(entry: ChangelogEntry, heading: string): string[] {
  const labelList = entry.platforms.filter((p) => p !== 'general').map(platformLabel).join(', ')
  const out: string[] = []
  if (entry.title) out.push(`${heading} ${entry.title}${labelList ? ` (${labelList})` : ''}`, '')
  else if (labelList) out.push(`${heading} ${labelList}`, '')
  const body = entryBodyMarkdown(entry)
  if (body) out.push(body, '')
  return out
}

export const formatChangelogDayMd = (appName: string, day: ChangelogDay) =>
  [`# ${appName} — ${day.label}`, '', ...day.entries.flatMap((e) => renderEntryMd(e, '##'))].join('\n').trimEnd() + '\n'

export const formatChangelogMd = (doc: ChangelogDocument) =>
  [
    `# ${doc.appName} — What's new`,
    '',
    ...(doc.days.length
      ? doc.days.flatMap((d) => [`## ${d.label}`, '', ...d.entries.flatMap((e) => renderEntryMd(e, '###'))])
      : ['No updates published yet.', '']),
  ].join('\n').trimEnd() + '\n'

export function formatFullChangelogDayMd(appName: string, day: FullChangelogDay): string {
  const lines = [`# ${appName} Full Changelog — ${day.label}`, '']
  if (day.entries.length) lines.push('## Highlights', '', ...day.entries.flatMap((e) => renderEntryMd(e, '###')))
  if (day.commits.length) lines.push('## Commits', '', ...day.commits.map((c) => `- \`${c.hash}\` ${c.subject}`), '')
  return lines.join('\n').trimEnd() + '\n'
}

export function formatFullChangelogMd(doc: FullChangelogDocument): string {
  const lines = [
    `# ${doc.appName} Full Changelog`,
    '',
    `Deterministic log of repository changes (${doc.totalCommits} ${doc.totalCommits === 1 ? 'commit' : 'commits'}). Human-readable updates: \`/changelog\`.`,
    '',
    ...(doc.days.length
      ? doc.days.flatMap((d) => [
          `## ${d.label}`,
          '',
          ...d.entries.flatMap((e) => renderEntryMd(e, '###')),
          ...(d.commits.length ? [...d.commits.map((c) => `- \`${c.hash}\` ${c.subject}`), ''] : []),
        ])
      : ['No repository changes recorded yet.', '']),
  ]
  return lines.join('\n').trimEnd() + '\n'
}
