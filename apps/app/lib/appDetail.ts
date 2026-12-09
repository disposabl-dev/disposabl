// App detail + previews data: types, hand-built Convex refs, pure helpers.
//
// Refs follow the S10/S5 pattern (Symbol.for('functionName')): backend
// functions (apps/index:getPage etc.) do not exist yet and no
// ConvexProvider is mounted, so nothing here calls them — UI renders over
// stub state until the backend lands (see routes/apps/[slug]/index.tsx).
//
// Status colors are Exact's filter pairs verbatim
// (apps/apps/app-detail.contract:147-149 filterBg/filterFg):
//   in_review amber, published green, closed red, archived slate.

import type { FunctionReference } from 'convex/server'
import { ld } from './tokens'

export interface PlatformLink {
  platform: string
  url?: string
  kind: 'link' | 'mcp' | 'api'
}

export interface ReleaseInfo {
  id: string
  status: 'live' | 'building' | 'failed' | 'native'
  updatedAt: number
  links: PlatformLink[]
}

export type PreviewStatus =
  | 'open'
  | 'in-review'
  | 'published'
  | 'closed'
  | 'archived'
  | 'building'

export interface PreviewItem {
  id: string
  title: string
  status: PreviewStatus
  createdAt: number
  summary?: string
  prNumber?: number
  mediaKind?: 'video' | 'screenshots' | null
  /** Delivery channel shown in the review modal (Exact: OTA vs native binary). */
  delivery?: 'ota' | 'native'
  platforms: string[]
  webUrl?: string
}

export interface AppPageData {
  slug: string
  name: string
  iconUrl?: string
  owner: boolean
  signedOut?: boolean
  releases: ReleaseInfo[]
  previews: PreviewItem[]
  previewTotal: number
}

// --- Hand-built Convex refs -----------------------------------------------

function queryRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'query', 'public', Args, Return>
}

function actionRef<Args extends Record<string, unknown>, Return>(name: string) {
  return {
    [Symbol.for('functionName')]: name,
  } as unknown as FunctionReference<'action', 'public', Args, Return>
}

/** apps/index:getPage — public app page (Exact app-sources.ts getAppPage). */
export const getAppPageRef = queryRef<{ slug: string }, AppPageData>('apps/index:getPage')

/** apps/index:getOwnedPage — owner app page with previews (Exact getOwnedAppPage). */
export const getOwnedAppPageRef = queryRef<{ slug: string }, AppPageData>(
  'apps/index:getOwnedPage',
)

export interface PreviewActionReply {
  ok: boolean
  error?: string
}

/** previews/index:refresh — wake/rebuild a preview backend. */
export const refreshPreviewRef = actionRef<{ previewId: string }, PreviewActionReply>(
  'previews/index:refresh',
)

/** previews/index:publish — promote a preview to production. */
export const publishPreviewRef = actionRef<{ previewId: string }, PreviewActionReply>(
  'previews/index:publish',
)

/** previews/index:discardAndClose — discard a preview. */
export const discardPreviewRef = actionRef<{ previewId: string }, PreviewActionReply>(
  'previews/index:discardAndClose',
)

/** previews/index:syncMetadata — sync preview metadata for an app. */
export const syncPreviewsRef = actionRef<{ slug: string }, { synced: number }>(
  'previews/index:syncMetadata',
)

// --- Pure helpers ----------------------------------------------------------

export const PREVIEW_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'in-review', label: 'In review' },
  { id: 'published', label: 'Published' },
  { id: 'closed', label: 'Closed' },
  { id: 'archived', label: 'Archived' },
] as const

export type PreviewFilterId = (typeof PREVIEW_FILTERS)[number]['id']

function matchesFilter(preview: PreviewItem, filter: PreviewFilterId): boolean {
  switch (filter) {
    case 'all':
      return true
    case 'in-review':
      return preview.status === 'open' || preview.status === 'in-review'
    case 'published':
      return preview.status === 'published'
    case 'closed':
      return preview.status === 'closed'
    case 'archived':
      return preview.status === 'archived'
  }
}

/** Filter previews by status filter + case-insensitive title/summary search. */
export function filterPreviews(
  previews: readonly PreviewItem[],
  opts: { search: string; filter: PreviewFilterId },
): PreviewItem[] {
  const q = opts.search.trim().toLowerCase()
  return previews.filter((preview) => {
    if (!matchesFilter(preview, opts.filter)) return false
    if (q === '') return true
    return (
      preview.title.toLowerCase().includes(q) ||
      (preview.summary ?? '').toLowerCase().includes(q)
    )
  })
}

/** Count previews per filter id (based on the loaded list passed in). */
export function previewFilterCounts(
  previews: readonly PreviewItem[],
): Record<PreviewFilterId, number> {
  const counts: Record<PreviewFilterId, number> = {
    all: previews.length,
    'in-review': 0,
    published: 0,
    closed: 0,
    archived: 0,
  }
  for (const preview of previews) {
    if (matchesFilter(preview, 'in-review')) counts['in-review']++
    if (matchesFilter(preview, 'published')) counts.published++
    if (matchesFilter(preview, 'closed')) counts.closed++
    if (matchesFilter(preview, 'archived')) counts.archived++
  }
  return counts
}

/**
 * Status pill colors — Exact app-detail.contract:147-149 verbatim pairs.
 * 'open'/'building' are transient in-review states and share the amber pair.
 */
export function statusColors(status: PreviewStatus): { bg: string; fg: string } {
  switch (status) {
    case 'published':
      return { bg: ld('#dcfce7', '#052e16'), fg: ld('#166534', '#4ade80') }
    case 'closed':
      return { bg: ld('#fee2e2', '#450a0a'), fg: ld('#991b1b', '#f87171') }
    case 'archived':
      return { bg: ld('#e2e8f0', '#1e293b'), fg: ld('#334155', '#cbd5e1') }
    case 'open':
    case 'in-review':
    case 'building':
      return { bg: ld('#fef3c7', '#451a03'), fg: ld('#92400e', '#fbbf24') }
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

function formatDate(ts: number): string {
  const date = new Date(ts)
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`
}

/**
 * Relative age: '12s ago' / '3m ago' / '2h ago' / '4d ago', falling back to
 * 'Mar 3' for older or future timestamps. Invalid inputs -> ''.
 */
export function formatAge(ts: number, now: number): string {
  if (!Number.isFinite(ts) || !Number.isFinite(now) || ts <= 0) return ''
  const diffMs = now - ts
  if (diffMs < 0) return formatDate(ts)
  const seconds = Math.floor(diffMs / 1000)
  if (seconds < 60) return `${Math.max(1, seconds)}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return formatDate(ts)
}

/** Publishable previews are the open / in-review ones (Exact review modal). */
export function canPublish(preview: PreviewItem): boolean {
  return preview.status === 'open' || preview.status === 'in-review'
}

/** Discardable previews mirror publishable ones (Exact: open previews only). */
export function canDiscard(preview: PreviewItem): boolean {
  return canPublish(preview)
}
