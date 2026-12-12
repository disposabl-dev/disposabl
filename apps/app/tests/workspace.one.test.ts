import { expect, open, test } from 'one/test'

test(
  'preview rows reveal a build issue and a store handoff',
  async () => {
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
  },
  { targets: ['headless', 'web'] },
)

test(
  'a template returns to the editable composer with voice and platform controls',
  async () => {
    const app = await open({ path: '/', width: 1024, height: 820, appearance: 'dark' })
    await app.getByRole('link', { name: 'Neon Drift' }).tap()
    await app.getByRole('link', { name: 'Use idea' }).tap()
    await expect(app.getByTestId('platform-picker')).toExist()
    await expect(app.getByRole('button', { name: 'Dictate message' })).toExist()
    await expect(app.getByRole('button', { name: 'Send' })).toExist()
  },
  { targets: ['headless', 'web'] },
)

test(
  'the platform menu stays open for multiple selections',
  async () => {
    const app = await open({ path: '/', width: 390, height: 844 })
    const picker = (names: string) => app.getByRole('button', { name: 'Platforms, ' + names })
    await picker('Web').tap()
    const choice = (name: string) => app.getByRole('menuitemcheckbox', { name })
    const targets = [
      'iOS',
      'Android',
      'macOS',
      'API',
      'MCP',
      'CLI',
      'SDK',
      'Claude plugin',
      'Codex plugin',
    ]
    for (const name of targets) await choice(name).tap()
    await expect(picker(['Web', ...targets].join(', '))).toExist()
    for (const name of targets) await choice(name).tap()
    await expect(picker('Web')).toExist()
  },
  { targets: ['web'] },
)

test(
  'Continue opens account access and closes without leaving the composer',
  async () => {
    const app = await open('/')
    await app.clock.advance(650)
    await app.getByRole('button', { name: 'Continue' }).tap()
    const close = app.getByRole('button', { name: 'Close' })
    // Wait for the native sheet to finish presenting before dismissing it.
    await app.clock.advance(850)
    for (let i = 0; i < 15 && (await close.count()) === 0; i++) await app.clock.advance(200)
    await close.tap()
    await app.clock.advance(600)
    await expect(app.getByRole('button', { name: 'Send' })).toExist()
  },
  { targets: ['web', 'ios', 'android', 'macos'] },
)

test(
  'Downloads is public and links to all three clients',
  async () => {
    const app = await open({ path: '/', width: 320, height: 640 })
    await app.getByRole('link', { name: 'Downloads' }).tap()
    for (const name of ['Download for Mac', 'App Store', 'Google Play', 'Continue in browser']) {
      await expect(app.getByRole('link', { name })).toExist()
    }
    await app.getByRole('link', { name: 'Continue in browser' }).tap()
    await expect(app.getByTestId('platform-picker')).toExist()
  },
  { targets: ['web'] },
)

test(
  'macOS keeps route content visible after leaving the home screen',
  async () => {
    const app = await open({ path: '/' })
    const go = async (name: string) => {
      await app.getByRole('link', { name }).tap()
      await app.clock.advance(450)
    }
    await app.clock.advance(850)
    await go('My apps')
    await go('Close')
    await app.clock.advance(600)
    await expect(app.getByRole('button', { name: 'Platforms, Web' })).toExist()
    await go('Downloads')
    for (const name of ['Download for Mac', 'App Store', 'Google Play']) {
      await expect(app.getByRole('button', { name })).toExist()
    }
    await go('New')
    await go('Pocket Chef')
    await app.getByRole('button', { name: 'Android, Failed' }).tap()
    await app.clock.advance(300)
    await expect(app.getByRole('button', { name: 'Google Play, Set up' })).toExist()
    await go('Use idea')
    await expect(app.getByRole('button', { name: 'Dictate message' })).toExist()
    await expect(app.getByRole('button', { name: 'Platforms, Web' })).toExist()
  },
  { targets: ['macos'] },
)
