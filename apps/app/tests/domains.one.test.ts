import { expect, open, test } from 'one/test'

test('unified domains flow adapts by input for Search & Buy, Connect Existing, and Refresh in one place', async () => {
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

  // Single unified Domains view (no 3-tab silo): omnibox + connected domains together
  await expect(app.getByRole('heading', { name: 'Domains' })).toExist()
  const omniInput = app.getByRole('textbox', { name: 'Search or enter a domain' })
  await expect(omniInput).toExist()
  await expect(app.getByText('Connected · 2')).toExist()

  // Refresh pending Convex domain right in place
  await app.getByRole('button', { name: 'Refresh gifts.snowglobe3d.app' }).tap()
  await app.clock.advance(160)
  await expect(app.getByRole('status')).toExist()

  // Search keyword -> live prices & availability -> 1-click Buy & Connect
  await app.getByRole('button', { name: 'Search snowglobe3d domains' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('snowglobe3d.dev')).toExist()
  await expect(app.getByText('11/12 left')).toExist()

  await app.getByRole('button', { name: 'Buy and connect snowglobe3d.dev' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('Connected · 3')).toExist()

  // Type an existing domain in the SAME box -> instant data-driven Connect button (zero tab switch!)
  await omniInput.fill('cook.mykitchen.org')
  await app.clock.advance(100)
  await app.getByRole('button', { name: 'Connect cook.mykitchen.org' }).tap()
  await app.clock.advance(160)
  await expect(app.getByText('cook.mykitchen.org')).toExist()
  await expect(app.getByText('Connected · 4')).toExist()
})
