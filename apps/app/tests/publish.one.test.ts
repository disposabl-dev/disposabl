import { expect, open, test } from 'one/test'

test('app details shows store review summary and Publish modal works for App Store and Google Play', async () => {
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
  await expect(app.getByText('Not live yet')).toExist()

  await summaryBtn.tap()
  await app.clock.advance(200)
  await expect(app.getByRole('heading', { name: 'Publish' })).toExist()
  await expect(app.getByText('Publish from TestFlight')).toExist()
  await expect(app.getByText('Status log')).toExist()
  await expect(app.getByRole('button', { name: 'App Store' })).toExist()
  await expect(app.getByRole('button', { name: 'Google Play' })).toExist()
  await expect(app.getByRole('button', { name: 'Publish to App Store' })).toExist()

  // Switch to Listing tab for Apple
  await app.getByRole('button', { name: 'Listing' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Store copy')).toExist()
  await expect(app.getByText('App Review details')).toExist()
  await expect(app.getByRole('button', { name: 'Save listing' })).toExist()

  // Switch to Media tab for Apple (includes iPhone Duo and App Preview video)
  await app.getByRole('button', { name: 'Media' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Upload screenshots')).toExist()
  await expect(app.getByText('App Preview video')).toExist()
  await expect(app.getByText('iPhone Duo')).toExist()

  // Switch to Google Play and verify Listing & Media parity
  await app.getByRole('button', { name: 'Google Play' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Promo video')).toExist()
  await expect(app.getByRole('button', { name: 'Save video URL' })).toExist()
  await expect(app.getByText('Feature graphic (1024×500)')).toExist()

  await app.getByRole('button', { name: 'Listing' }).tap()
  await app.clock.advance(80)
  await expect(app.getByText('Release notes & links')).toExist()
  await expect(app.getByText('Tracks')).toExist()
})
