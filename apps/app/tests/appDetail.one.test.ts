import { expect, open, test } from 'one/test'
import {
  canDiscard,
  canPublish,
  filterPreviews,
  formatAge,
  previewFilterCounts,
  statusColors,
  type PreviewItem,
} from '../lib/appDetail'

function preview(partial: Partial<PreviewItem> & { id: string }): PreviewItem {
  return {
    title: partial.id,
    status: 'open',
    createdAt: 0,
    platforms: [],
    ...partial,
  }
}

const PREVIEWS: PreviewItem[] = [
  preview({ id: 'p1', title: 'Onboarding flow', summary: 'New welcome screens', status: 'open' }),
  preview({ id: 'p2', title: 'Dark mode fix', summary: 'Theme tokens', status: 'in-review' }),
  preview({ id: 'p3', title: 'Checkout v2', summary: 'Stripe flow', status: 'published' }),
  preview({ id: 'p4', title: 'Old experiment', status: 'closed' }),
  preview({ id: 'p5', title: 'Archived spike', status: 'archived' }),
  preview({ id: 'p6', title: 'Building now', status: 'building' }),
]

test('filterPreviews filters by status and search', () => {
  expect(filterPreviews(PREVIEWS, { search: '', filter: 'all' }).length).toBe(6)
  expect(filterPreviews(PREVIEWS, { search: '', filter: 'in-review' }).map((p) => p.id)).toEqual([
    'p1',
    'p2',
  ])
  expect(filterPreviews(PREVIEWS, { search: '', filter: 'published' }).map((p) => p.id)).toEqual(['p3'])
  expect(filterPreviews(PREVIEWS, { search: '', filter: 'closed' }).map((p) => p.id)).toEqual(['p4'])
  expect(filterPreviews(PREVIEWS, { search: '', filter: 'archived' }).map((p) => p.id)).toEqual(['p5'])
  expect(filterPreviews(PREVIEWS, { search: 'onboarding', filter: 'all' }).map((p) => p.id)).toEqual(['p1'])
  expect(filterPreviews(PREVIEWS, { search: 'STRIPE', filter: 'all' }).map((p) => p.id)).toEqual(['p3'])
  expect(filterPreviews(PREVIEWS, { search: 'onboarding', filter: 'published' })).toEqual([])
})

test('previewFilterCounts counts each filter', () => {
  expect(previewFilterCounts(PREVIEWS)).toEqual({
    all: 6,
    'in-review': 2,
    published: 1,
    closed: 1,
    archived: 1,
  })
  expect(previewFilterCounts([])).toEqual({
    all: 0,
    'in-review': 0,
    published: 0,
    closed: 0,
    archived: 0,
  })
})

test('canPublish and canDiscard only allow open/in-review previews', () => {
  const matrix: [PreviewItem['status'], boolean][] = [
    ['open', true],
    ['in-review', true],
    ['published', false],
    ['closed', false],
    ['archived', false],
    ['building', false],
  ]
  for (const [status, expected] of matrix) {
    const p = preview({ id: `x-${status}`, status })
    expect(canPublish(p)).toBe(expected)
    expect(canDiscard(p)).toBe(expected)
  }
})

test('statusColors are distinct per status group with Exact pairs', () => {
  expect(statusColors('in-review').bg).toBe('light-dark(#fef3c7, #451a03)')
  expect(statusColors('published').fg).toBe('light-dark(#166534, #4ade80)')
  expect(statusColors('closed').bg).toBe('light-dark(#fee2e2, #450a0a)')
  expect(statusColors('archived').fg).toBe('light-dark(#334155, #cbd5e1)')
  const bgs = new Set([
    statusColors('in-review').bg,
    statusColors('published').bg,
    statusColors('closed').bg,
    statusColors('archived').bg,
  ])
  expect(bgs.size).toBe(4)
})

test('formatAge summarizes recent times and falls back to a date', () => {
  const now = new Date(2026, 11, 9, 12, 0, 0).getTime()
  expect(formatAge(now - 30_000, now)).toBe('30s ago')
  expect(formatAge(now - 5 * 60_000, now)).toBe('5m ago')
  expect(formatAge(now - 2 * 3_600_000, now)).toBe('2h ago')
  expect(formatAge(now - 3 * 86_400_000, now)).toBe('3d ago')
  expect(formatAge(new Date(2026, 2, 3).getTime(), now)).toBe('Mar 3')
  expect(formatAge(Number.NaN, now)).toBe('')
  expect(formatAge(0, now)).toBe('')
})

test('app detail stub shows the slug as its heading', async () => {
  const app = await open('/apps/sample')
  await expect(app.getByRole('heading', { name: 'sample' })).toExist()
  await expect(app.getByTestId('app-detail')).toExist()
})
