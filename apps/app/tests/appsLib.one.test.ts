import { expect, open, test } from 'one/test'
import {
  dedupeApps,
  filterApps,
  formatAppDate,
  paginateApps,
  sortApps,
  type AppSummary,
} from '../lib/apps'

function app(partial: Partial<AppSummary> & { _id: string }): AppSummary {
  return {
    slug: partial._id,
    name: partial._id,
    platforms: [],
    updatedAt: 0,
    createdAt: 0,
    ...partial,
  }
}

test('dedupeApps keeps the latest updatedAt per id', () => {
  const older = app({ _id: 'a', slug: 'a', name: 'Old', updatedAt: 10 })
  const newer = app({ _id: 'a', slug: 'a', name: 'New', updatedAt: 20 })
  const other = app({ _id: 'b', slug: 'b', name: 'Bee', updatedAt: 5 })
  const result = dedupeApps([older, other, newer])
  expect(result.length).toBe(2)
  expect(result.find((a) => a._id === 'a')?.name).toBe('New')
  // Order-independent latest-wins: newer first still wins.
  expect(dedupeApps([newer, older]).length).toBe(1)
  expect(dedupeApps([newer, older])[0].name).toBe('New')
})

test('filterApps matches search and platform intersection', () => {
  const apps = [
    app({ _id: '1', slug: 'pocket-chef', name: 'Pocket Chef', platforms: ['web', 'ios'] }),
    app({ _id: '2', slug: 'neon-drift', name: 'Neon Drift', platforms: ['ios', 'android'] }),
    app({ _id: '3', slug: 'inbox', name: 'Inbox Zero', platforms: ['api', 'mcp'] }),
  ]
  expect(filterApps(apps, { search: 'CHEF', platforms: [] }).map((a) => a._id)).toEqual(['1'])
  expect(filterApps(apps, { search: 'neon', platforms: [] }).map((a) => a._id)).toEqual(['2'])
  expect(filterApps(apps, { search: '', platforms: ['android'] }).map((a) => a._id)).toEqual(['2'])
  expect(filterApps(apps, { search: '', platforms: ['web', 'api'] }).map((a) => a._id)).toEqual([
    '1',
    '3',
  ])
  expect(filterApps(apps, { search: 'pocket', platforms: ['android'] })).toEqual([])
  expect(filterApps(apps, { search: '', platforms: [] }).length).toBe(3)
})

test('sortApps orders by updated and by created with slug tiebreak', () => {
  const apps = [
    app({ _id: '1', slug: 'b', updatedAt: 10, createdAt: 30 }),
    app({ _id: '2', slug: 'a', updatedAt: 10, createdAt: 20 }),
    app({ _id: '3', slug: 'c', updatedAt: 40, createdAt: 5 }),
  ]
  expect(sortApps(apps, 'updated').map((a) => a._id)).toEqual(['3', '1', '2'])
  expect(sortApps(apps, 'created').map((a) => a._id)).toEqual(['1', '2', '3'])
  // Input untouched.
  expect(apps.map((a) => a._id)).toEqual(['1', '2', '3'])
})

test('paginateApps slices pages and clamps out-of-range pages', () => {
  const apps = Array.from({ length: 30 }, (_, i) =>
    app({ _id: `${i}`, slug: `app-${i}`, updatedAt: i }),
  )
  const first = paginateApps(apps, 0)
  expect(first.items.length).toBe(25)
  expect(first.page).toBe(0)
  expect(first.pageCount).toBe(2)
  expect(first.total).toBe(30)
  const second = paginateApps(apps, 1)
  expect(second.items.length).toBe(5)
  expect(second.items[0]._id).toBe('25')
  expect(paginateApps(apps, 99).page).toBe(1)
  expect(paginateApps(apps, -3).page).toBe(0)
  expect(paginateApps([], 0)).toEqual({ items: [], page: 0, pageCount: 0, total: 0 })
  expect(paginateApps(apps, 1, 10).pageCount).toBe(3)
})

test('formatAppDate formats month/day and guards NaN', () => {
  expect(formatAppDate(new Date(2026, 11, 9).getTime())).toBe('Dec 9')
  expect(formatAppDate(new Date(2026, 0, 5).getTime())).toBe('Jan 5')
  expect(formatAppDate(Number.NaN)).toBe('')
  expect(formatAppDate(Number.POSITIVE_INFINITY)).toBe('')
})

test('apps library empty state shows a heading and Create app', async () => {
  const app = await open('/apps')
  await expect(app.getByRole('heading')).toExist()
  const create = app.getByRole('button', { name: 'Create app' })
  const count = await create.count()
  expect(count >= 1).toBe(true)
  await expect(app.getByTestId('apps-empty')).toExist()
})
