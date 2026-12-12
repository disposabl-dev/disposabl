import { expect, open, test } from 'one/test'

test('preview rows reveal a build issue and a store handoff', async () => {
  const app = await open({ path: '/apps/pocket-chef', width: 390, height: 844 })
  const button = (name: string) => app.getByRole('button', { name })
  await button('Android, Failed').tap()
  await expect(app.getByRole('region', { name: 'Build details' })).toExist()
  await button('Google Play, Set up').tap()
  await button('Finish setup').tap()
  await button('Send to internal testing').tap()
  await expect(button('Google Play, Processing')).toExist()
  await button('Finish processing').tap()
  await button('Submit for review').tap()
  await expect(button('Google Play, In review')).toExist()
  await button('Preview approval').tap()
  await expect(button('Google Play, Live')).toExist()
})

test('a template returns to the editable composer with voice and platform controls', async () => {
  const app = await open({ path: '/', width: 1024, height: 820, appearance: 'dark' })
  await app.getByRole('link', { name: 'Neon Drift' }).tap()
  await app.getByRole('link', { name: 'Use idea' }).tap()
  await expect(app.getByTestId('platform-picker')).toExist()
  await expect(app.getByRole('button', { name: 'Dictate message' })).toExist()
  await expect(app.getByRole('button', { name: 'Send' })).toExist()
})

test(
  'the platform menu stays open for multiple selections',
  async () => {
    const app = await open({ path: '/', width: 390, height: 844 })
    await app.getByRole('button', { name: 'All platforms' }).tap()
    const choice = (name: string) => app.getByRole('menuitemcheckbox', { name })
    await choice('macOS').tap()
    await choice('Android').tap()
    await expect(app.getByRole('button', { name: '2 platforms' })).toExist()
  },
  { targets: ['web'] },
)

test(
  'Continue opens account access and closes without leaving the composer',
  async () => {
    const app = await open({ path: '/', width: 390, height: 844 })
    await app.getByRole('button', { name: 'Continue' }).tap()
    await app.clock.advance(850)
    await app.getByRole('button', { name: 'Close' }).tap()
    await app.clock.advance(600)
    await expect(app.getByRole('button', { name: 'Send' })).toExist()
  },
  { targets: ['web', 'ios', 'android', 'macos'] },
)
