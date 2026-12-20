import { expect, open, test } from 'one/test'

test('app details shows custom domains summary and supports Search & Buy, Connect Existing, and Refresh', async () => {
  const app = await open({
    path: '/apps',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  await app.getByRole('button', { name: 'Open Pocket Chef details' }).tap()
  await app.clock.advance(80)

  const summaryBtn = app.getByRole('button', { name: 'Manage custom domains for Pocket Chef' })
  await expect(summaryBtn).toExist()
  await expect(app.getByText('pocketchef.app')).toExist()

  await summaryBtn.tap()
  await app.clock.advance(200)

  await expect(app.getByRole('heading', { name: 'Domains' })).toExist()
  await expect(app.getByRole('button', { name: 'Connected (2)' })).toExist()
  await expect(app.getByRole('button', { name: 'Search & Buy' })).toExist()
  await expect(app.getByRole('button', { name: 'Connect Existing' })).toExist()

  // Search & Buy with live pricing + availability + rate limit + auto-connect
  await app.getByRole('button', { name: 'Search & Buy' }).tap()
  await app.clock.advance(120)
  await app.getByRole('button', { name: 'Search' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('pocketchef.dev')).toExist()
  await expect(app.getByText('11/12 searches')).toExist()

  await app.getByRole('button', { name: 'Buy and connect pocketchef.dev' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('pocketchef.dev')).toExist()

  // Refresh domain status
  await app.getByRole('button', { name: 'Refresh pocketchef.dev' }).tap()
  await app.clock.advance(160)
  await expect(app.getByRole('status')).toExist()

  // Connect Existing domain with zero gating
  await app.getByRole('button', { name: 'Connect Existing' }).tap()
  await app.clock.advance(120)
  await app.getByRole('textbox', { name: 'Existing domain name' }).fill('cook.mykitchen.org')
  await app.getByRole('button', { name: 'Connect' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('cook.mykitchen.org')).toExist()
})
