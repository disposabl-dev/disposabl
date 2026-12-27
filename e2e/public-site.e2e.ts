import { describe, expect, test as base } from 'e2e'
import type config from '../e2e.config.ts'

const test = base.extend<{}, {}, typeof config>()

describe('public site', () => {
  test('landing page renders primary hero heading', async ({ app, screen }) => {
    await app.open('/')

    await expect(
      screen.getByRole('heading', { name: /Build native apps from one prompt/i }),
    ).toBeVisible()
  })

  test('docs page navigates to agent docs index', async ({ app, screen }) => {
    await app.open('/docs')
    await screen.getByRole('heading', { name: /Disposabl Documentation/i }).waitFor()

    await screen.getByRole('link', { name: /Agent docs index/i }).tap()

    await expect(
      screen.getByRole('heading', { name: /Disposabl Kit Documentation/i }),
    ).toBeVisible()
  })

  test('agent docs index renders directly', async ({ app, screen }) => {
    await app.open('/docs/agent')

    await expect(
      screen.getByRole('heading', { name: /Disposabl Kit Documentation/i }),
    ).toBeVisible()
  })

  test('pricing page renders plan heading', async ({ app, screen }) => {
    await app.open('/pricing')

    await expect(screen.getByRole('heading', { name: /Simple credit plans/i })).toBeVisible()
  })

  test('changelog page renders release heading', async ({ app, screen }) => {
    await app.open('/changelog')

    await expect(screen.getByRole('heading', { name: /^What['’]s new$/i })).toBeVisible()
  })

  test('unknown route returns 404', async ({ request }) => {
    const response = await request.get('/__missing_route__')

    expect(response.status).toBe(404)
  })

  test('local GitHub emulator service responds', async ({ request, services }) => {
    const response = await request.get(`${services.github.url}/meta`)

    expect(response.status).toBe(200)
  })
})
