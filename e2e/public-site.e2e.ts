import { expect, test } from 'e2e'

test('landing page and docs navigation work end-to-end', async ({ app, screen }) => {
  await app.open('/')
  await expect(screen.getByRole('heading', { name: /Build native apps from one prompt/i })).toBeVisible()

  await app.open('/docs')
  await expect(screen.getByRole('heading', { name: /Disposabl Documentation/i })).toBeVisible()

  await screen.getByRole('link', { name: /Agent docs index/i }).tap()
  await expect(screen.getByRole('heading', { name: /Disposabl Kit Documentation/i })).toBeVisible()
})

test('pricing and changelog pages render cleanly', async ({ app, screen }) => {
  await app.open('/pricing')
  await expect(screen.getByRole('heading', { name: /Simple credit plans/i })).toBeVisible()

  await app.open('/changelog')
  await expect(screen.getByRole('heading', { name: /^What['’]s new$/i })).toBeVisible()
})
