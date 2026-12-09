import { expect, open, test } from 'one/test'

test('shell header shows the heading and primary navigation links', async () => {
  const app = await open('/')
  await expect(app.getByRole('heading')).toExist()
  await expect(app.getByRole('link', { name: 'Pricing' })).toExist()
  await expect(app.getByRole('link', { name: 'Downloads' })).toExist()
  await expect(app.getByRole('link', { name: 'Changelog' })).toExist()
  await expect(app.getByRole('link', { name: 'Apps' })).toExist()
})
