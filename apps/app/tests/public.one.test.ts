import { expect, open, test } from 'one/test'

test('pricing shows the heading and plan names', async () => {
  const app = await open('/pricing')
  await expect(app.getByRole('heading', { name: 'Simple pricing' })).toExist()
  await expect(app.getByRole('heading', { name: 'Lite' })).toExist()
  await expect(app.getByRole('heading', { name: 'Factory' })).toExist()
  await expect(app.getByTestId('pricing-notice')).toExist()
})

test('downloads shows the heading', async () => {
  const app = await open('/downloads')
  await expect(app.getByRole('heading', { name: 'Download Disposabl' })).toExist()
})

test('legal privacy shows the Privacy heading', async () => {
  const app = await open('/legal/privacy')
  await expect(app.getByRole('heading', { name: 'Privacy policy' })).toExist()
})

test('changelog shows a heading', async () => {
  const app = await open('/changelog')
  await expect(app.getByRole('heading', { name: "What's new" })).toExist()
  await expect(app.getByTestId('public-changelog')).toExist()
})
