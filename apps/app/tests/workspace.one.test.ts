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

test('a game idea can be customized for fewer platforms', async () => {
  const app = await open({ path: '/', width: 1024, height: 820, appearance: 'dark' })
  await app.getByRole('link', { name: 'Neon Drift' }).tap()
  await app.getByRole('link', { name: 'Use idea' }).tap()
  await app.getByRole('button', { name: 'All platforms' }).tap()
  await app.getByRole('button', { name: 'macOS' }).tap()
  await expect(app.getByRole('button', { name: '3 platforms' })).toExist()
})
