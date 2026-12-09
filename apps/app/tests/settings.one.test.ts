import { expect, open, test } from 'one/test'

test('settings shows the Settings heading and Close button', async () => {
  const app = await open('/settings')
  await expect(app.getByRole('heading', { name: 'Settings' })).toExist()
  await expect(app.getByRole('button', { name: 'Close' })).toExist()
})

test('settings shows appearance/accent selects and subscription', async () => {
  const app = await open('/settings')
  await expect(app.getByRole('combobox', { name: 'Appearance' })).toExist()
  await expect(app.getByRole('combobox', { name: 'Accent color' })).toExist()
  await expect(app.getByTestId('settings-subscription')).toExist()
})

test('settings signed-out stub shows the Sign in row', async () => {
  const app = await open('/settings')
  await expect(app.getByTestId('settings-sign-in')).toExist()
})
