// Apps library data: summary/thread types, hand-built Convex refs, and
// pure list helpers.
//
// Refs follow the S10 billing pattern (Symbol.for('functionName')): the
// backend functions do not exist yet and no ConvexProvider is mounted, so
// nothing here calls them — UI renders over local state until the backend
// lands, then ONE line wires it (see routes/apps/index.tsx).
//
// Helpers mirror Exact's AppsListSection + loadAppList semantics
// (apps/apps/app-list.ts:13-39, app.contract AppsListSection): dedupe by
// id keeping the latest update, case-insensitive name/slug search,
// platform intersection filter, updated/created sort with slug tiebreak,
// 25-per-page pagination.

import type { FunctionReference } from 'convex/server'

export interface AppSummary {
  _id: string
  slug: string
  name: string
  iconUrl?: string
  platforms: string[]
  updatedAt: number
  createdAt: number
  status?: 'published' | 'draft'
}

export interface DraftThread {
  _id: string
  label: string
  status: 'setting-up' | 'new'
  updatedAt: number
}

export const PLATFORM_FILTERS = [
  'web',
  'ios',
  'android',
  'macos',
  'windows',
  'linux',
  'api',
  'mcp',
  'cli',
  'sdk',
  'claude',
  'codex',
] as const

export type AppSort = 'updated' | 'created'

// --- Hand-built Convex refs -----------------------------------------------
// Same pattern as lib/billing.ts: importing backend generated APIs breaks
// native bundling, so reference by name. Shapes assume the One backend
// returns normalized summaries (Exact's raw apps/index:list page carries
// appSlug/appName/prod/live releases instead — see app-list.ts LibraryApp;
// normalize at the wiring site if the backend keeps that shape).

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

export interface AppsPage {
  page: AppSummary[]
  continueCursor: string
  isDone: boolean
}

/** apps/index:list — paginated app summaries (Exact: numItems 100/cursor loop). */
export const listAppsRef = queryRef<
  { paginationOpts: { cursor: string | null; numItems: number } },
  AppsPage
>('apps/index:list')

/** agent/index:listDraftThreads — unlinked draft chats for the library. */
export const listDraftThreadsRef = queryRef<Record<string, never>, DraftThread[]>(
  'agent/index:listDraftThreads',
)

// --- Pure helpers ----------------------------------------------------------

/** Dedupe by _id, keeping the entry with the latest updatedAt (later wins ties). */
export function dedupeApps(apps: readonly AppSummary[]): AppSummary[] {
  const byId = new Map<string, AppSummary>()
  for (const app of apps) {
    const existing = byId.get(app._id)
    if (!existing || app.updatedAt >= existing.updatedAt) {
      byId.set(app._id, app)
    }
  }
  return [...byId.values()]
}

/**
 * Filter by search (case-insensitive substring of name or slug) and by
 * platform (app must offer at least one selected platform; empty
 * selection = all).
 */
export function filterApps(
  apps: readonly AppSummary[],
  opts: { search: string; platforms: readonly string[] },
): AppSummary[] {
  const q = opts.search.trim().toLowerCase()
  return apps.filter((app) => {
    const matchesSearch =
      q === '' || app.name.toLowerCase().includes(q) || app.slug.toLowerCase().includes(q)
    const matchesPlatform =
      opts.platforms.length === 0 || app.platforms.some((p) => opts.platforms.includes(p))
    return matchesSearch && matchesPlatform
  })
}

/** Sort by updated (default) or created; ties broken by the other date, then slug. */
export function sortApps(apps: readonly AppSummary[], order: AppSort): AppSummary[] {
  const bySlug = (a: AppSummary, b: AppSummary) => a.slug.localeCompare(b.slug)
  return [...apps].sort((a, b) =>
    order === 'created'
      ? b.createdAt - a.createdAt || b.updatedAt - a.updatedAt || bySlug(a, b)
      : b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || bySlug(a, b),
  )
}

export interface AppPage {
  items: AppSummary[]
  /** Clamped current page (0-based). */
  page: number
  pageCount: number
  total: number
}

/** Slice one page (default 25, as in Exact) with bounds clamping. */
export function paginateApps(
  apps: readonly AppSummary[],
  page: number,
  pageSize = 25,
): AppPage {
  const total = apps.length
  const pageCount = Math.ceil(total / pageSize)
  const clamped = Math.min(Math.max(0, page), Math.max(0, pageCount - 1))
  const start = clamped * pageSize
  return {
    items: apps.slice(start, start + pageSize),
    page: clamped,
    pageCount,
    total,
  }
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/** Format a timestamp as 'Dec 9' (local month + day). NaN/invalid -> ''. */
export function formatAppDate(ts: number): string {
  if (!Number.isFinite(ts)) return ''
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`
}
