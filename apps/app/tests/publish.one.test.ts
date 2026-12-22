import { expect, open, test } from 'one/test'

test('app details opens full-screen Publishing page with dual state-machine pipelines and latest-build dropdown', async () => {
  const app = await open({
    path: '/apps',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  await app.getByRole('button', { name: 'Open SnowGlobe 3D details' }).tap()
  await app.clock.advance(80)

  const summaryBtn = app.getByRole('button', { name: 'Open store publishing for SnowGlobe 3D' })
  await expect(summaryBtn).toExist()
  await expect(app.getByText('Review in progress')).toExist()

  await summaryBtn.tap()
  await app.clock.advance(200)

  // Dedicated full-screen Publishing workspace (no cramped modal tabs)
  await expect(app.getByRole('heading', { name: 'Publishing' })).toExist()
  await expect(app.getByRole('button', { name: 'Back to app' })).toExist()
  await expect(app.getByText('App Store')).toExist()
  await expect(app.getByText('Google Play')).toExist()
  await expect(app.getByText('Draft')).toExist()
  await expect(app.getByText('Submitted')).toExist()
  await expect(app.getByText('Review')).toExist()
  await expect(app.getByText('Approved')).toExist()
  await expect(app.getByText('Live')).toExist()

  // Merged Store listing, Screenshots & video, and Activity disclosures
  await expect(app.getByText('Store listing')).toExist()
  await expect(app.getByText('Screenshots & video')).toExist()
  await expect(app.getByText('Submit to App Store')).toExist()
  await expect(app.getByText('Submit to Google Play')).toExist()

  // Expand Apple listing and media right inside Publishing
  await app.getByRole('button', { name: 'Store listing' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Store copy')).toExist()
  await expect(app.getByText('Store compliance URLs')).toExist()
  await expect(app.getByText('/legal/privacy')).toExist()
  await expect(app.getByText('/legal/delete-account')).toExist()

  // Store connections gear opens per-store setup; closing one does not close the other
  await app.getByRole('button', { name: 'Store connections' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('button', { name: 'Save App Store' })).toExist()
  await expect(app.getByRole('button', { name: 'Save Google Play' })).toExist()
  await app.getByRole('button', { name: 'Cancel' }).tap()
  await app.clock.advance(80)
  await expect(app.getByRole('button', { name: 'Save Google Play' })).toExist()
  await expect(app.getByRole('button', { name: 'Submit to App Store' })).toExist()
})
