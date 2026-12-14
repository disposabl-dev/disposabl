import type {
  ChangelogDay,
  ChangelogItem,
  ChangelogPlatform,
  ChangelogPlatformGroup,
} from './types'

export const DEFAULT_DAY_PREVIEW_LIMIT = 4

export function itemMatches(item: ChangelogItem, query: string): boolean {
  if (!query) return true
  if (item.title.toLowerCase().includes(query)) return true
  return item.bullets.some((bullet) => bullet.toLowerCase().includes(query))
}

export function filterGroup(
  group: ChangelogPlatformGroup,
  selectedPlatform: string,
  query: string,
): ChangelogPlatformGroup | null {
  if (selectedPlatform && group.platform !== selectedPlatform) return null
  if (!query) return group
  const platformMatches =
    group.label.toLowerCase().includes(query) || group.platform.toLowerCase().includes(query)
  if (platformMatches) return group
  const items = group.items
    .map((item) => {
      if (item.title.toLowerCase().includes(query)) return item
      const bullets = item.bullets.filter((bullet) => bullet.toLowerCase().includes(query))
      return bullets.length ? { ...item, bullets } : null
    })
    .filter((item): item is ChangelogItem => item !== null)
  if (!items.length) return null
  const changeCount = items.reduce((sum, item) => sum + item.bullets.length, 0)
  return { ...group, items, changeCount }
}

export interface FilteredChangelogDay {
  day: ChangelogDay
  groups: ChangelogPlatformGroup[]
  changeCount: number
}

export function filterChangelogDays(
  days: readonly ChangelogDay[],
  selectedPlatform: string,
  rawQuery: string,
  filterDate = '',
): FilteredChangelogDay[] {
  const query = rawQuery.trim().toLowerCase()
  const result: FilteredChangelogDay[] = []
  for (const day of days) {
    if (filterDate && day.date !== filterDate) continue
    const groups = day.platforms
      .map((group) => filterGroup(group, selectedPlatform, query))
      .filter((group): group is ChangelogPlatformGroup => group !== null)
    if (!groups.length) continue
    const changeCount = groups.reduce((sum, group) => sum + group.changeCount, 0)
    result.push({ day, groups, changeCount })
  }
  return result
}

export interface DayPreviewSlice {
  visibleGroups: ChangelogPlatformGroup[]
  totalBullets: number
  shownBullets: number
  hiddenBullets: number
  hiddenPlatforms: { platform: ChangelogPlatform; label: string }[]
}

export function sliceDayPreview(
  groups: readonly ChangelogPlatformGroup[],
  limit: number,
  expanded: boolean,
): DayPreviewSlice {
  const totalBullets = groups.reduce((sum, group) => sum + group.changeCount, 0)
  if (expanded || limit <= 0 || totalBullets <= limit) {
    return {
      visibleGroups: [...groups],
      totalBullets,
      shownBullets: totalBullets,
      hiddenBullets: 0,
      hiddenPlatforms: [],
    }
  }

  let remaining = limit
  const visibleGroups: ChangelogPlatformGroup[] = []
  const hiddenPlatforms: { platform: ChangelogPlatform; label: string }[] = []

  for (const group of groups) {
    if (remaining <= 0) {
      hiddenPlatforms.push({ platform: group.platform, label: group.label })
      continue
    }

    const items: ChangelogItem[] = []
    let groupShown = 0
    for (const item of group.items) {
      if (remaining <= 0) break
      const taken = item.bullets.slice(0, remaining)
      if (taken.length) {
        items.push({ title: item.title, bullets: taken })
        remaining -= taken.length
        groupShown += taken.length
      }
    }

    if (items.length) {
      visibleGroups.push({
        platform: group.platform,
        label: group.label,
        items,
        changeCount: groupShown,
      })
    }

    if (groupShown < group.changeCount && groupShown === 0) {
      hiddenPlatforms.push({ platform: group.platform, label: group.label })
    }
  }

  const shownBullets = limit - remaining
  return {
    visibleGroups,
    totalBullets,
    shownBullets,
    hiddenBullets: totalBullets - shownBullets,
    hiddenPlatforms,
  }
}

export function buildFilteredMarkdown(
  appName: string,
  filtered: readonly FilteredChangelogDay[],
  singleDay?: ChangelogDay,
): string {
  if (!filtered.length) return ''
  const lines: string[] = singleDay
    ? [`# ${appName} Changelog — ${singleDay.label}`, '']
    : [`# ${appName} Changelog`, '']

  for (const { day, groups } of filtered) {
    if (!singleDay) lines.push(`## ${day.label}`, '')
    const prefix = singleDay ? '##' : '###'
    for (const group of groups) {
      lines.push(`${prefix} ${group.label} (\`/changelog/${day.date}#${group.platform}\`)`, '')
      for (const item of group.items) {
        if (item.title) lines.push(`**${item.title}**`, '')
        for (const bullet of item.bullets) lines.push(`- ${bullet}`)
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
