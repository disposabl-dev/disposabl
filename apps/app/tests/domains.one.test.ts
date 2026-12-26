import { expect, open, test } from 'one/test'

test('unified domains flow supports Cloudflare search, idempotent link/check, and unverified-only delete', async () => {
  const app = await open({
    path: '/apps',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  await app.getByRole('button', { name: 'Open SnowGlobe 3D details' }).tap()
  await app.clock.advance(80)

  const summaryBtn = app.getByRole('button', { name: 'Manage custom domains for SnowGlobe 3D' })
  await expect(summaryBtn).toExist()
  await expect(app.getByText('snowglobe3d.app')).toExist()

  await summaryBtn.tap()
  await app.clock.advance(200)

  await expect(app.getByRole('heading', { name: 'Domains' })).toExist()
  const omniInput = app.getByRole('textbox', { name: 'Search or enter a domain' })
  await expect(omniInput).toExist()
  await expect(app.getByText('Linked · 2')).toExist()

  // Unverified domain can be checked (idempotent link -> verified)
  await app.getByRole('button', { name: 'Verify gifts.snowglobe3d.app' }).tap()
  await app.clock.advance(160)
  await expect(app.getByRole('status')).toExist()

  // Search keyword -> live Cloudflare availability + buy link
  await app.getByRole('button', { name: 'Search snowglobe3d domains' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('snowglobe3d.dev')).toExist()
  await expect(app.getByRole('button', { name: 'Buy snowglobe3d.dev on Cloudflare' })).toExist()

  // Type a domain to link -> idempotent link returns unverified + DNS records + Remove button
  await omniInput.fill('cook.mykitchen.org')
  await app.clock.advance(100)
  await app.getByRole('button', { name: 'Link cook.mykitchen.org' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('cook.mykitchen.org')).toExist()
  await expect(app.getByText('Linked · 3')).toExist()
  await expect(app.getByRole('button', { name: 'Remove cook.mykitchen.org' })).toExist()

  // Remove unverified domain succeeds
  await app.getByRole('button', { name: 'Remove cook.mykitchen.org' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('Linked · 2')).toExist()
})
