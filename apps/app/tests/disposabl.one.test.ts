import { expect, open, test } from 'one/test'

test('Home screen is serene and launches starter prompts into Chat', async () => {
  const app = await open({ path: '/', width: 1200, height: 800, appearance: 'light' })

  await expect(app.getByText('What would you like to build?')).toExist()
  await app.getByRole('button', { name: 'Use Meals starter idea' }).tap()
  await app.clock.advance(50)
  await app.getByRole('button', { name: 'Start building in chat' }).tap()
  await app.clock.advance(900)

  await expect(app.getByRole('button', { name: 'Load earlier messages' })).toExist()
})

test('Chat shows latest 5 messages and loads earlier messages in 5-message batches', async () => {
  const app = await open({ path: '/', width: 1200, height: 800, appearance: 'dark' })

  await app.getByRole('button', { name: 'Chat' }).tap()
  await app.clock.advance(50)

  // Latest 5 messages visible; earliest demo message hidden behind Load earlier messages
  await expect(app.getByRole('button', { name: 'Load earlier messages' })).toExist()
  await expect(
    app.getByText(
      'Create Pocket Chef — a calm weekly dinner planner that turns my menu into one grocery list.',
    ),
  ).toHaveCount(0)

  await app.getByRole('button', { name: 'Load earlier messages' }).tap()
  await app.clock.advance(300)

  await expect(
    app.getByText(
      'Create Pocket Chef — a calm weekly dinner planner that turns my menu into one grocery list.',
    ),
  ).toExist()
  await expect(app.getByText('Start of conversation')).toExist()
})

test('Apps list, search, App Detail bare platform logos, install modals, previews, and New App flow', async () => {
  const app = await open({ path: '/', width: 1200, height: 800, appearance: 'light' })

  await app.getByRole('button', { name: 'Apps' }).tap()
  await app.clock.advance(50)

  await expect(app.getByRole('button', { name: 'Open Pocket Chef details' })).toExist()
  await expect(app.getByRole('button', { name: 'Open Neon Drift details' })).toExist()

  // Open Pocket Chef detail
  await app.getByRole('button', { name: 'Open Pocket Chef details' }).tap()
  await app.clock.advance(50)

  // Open 3-Way iPhone Install modal via bare Apple logo button
  await app.getByRole('button', { name: 'iOS — OTA' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('Install on iPhone')).toExist()
  await expect(app.getByText('Instant via AppDrop')).toExist()
  await expect(app.getByText('Via Your Mac')).toExist()
  await app.getByRole('button', { name: 'Close' }).tap()
  await app.clock.advance(50)

  // Open 2-Way Android Install modal via bare Android logo button (currently building with Disposabl ring)
  await app.getByRole('button', { name: 'Android — Building' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('Install on Android')).toExist()
  await expect(app.getByText('Direct Install (APK)')).toExist()
  await app.getByRole('button', { name: 'Close' }).tap()
  await app.clock.advance(50)

  // Open QR Share modal
  await app.getByRole('button', { name: 'Show QR code for Pocket Chef' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('Share Pocket Chef')).toExist()
  await app.getByRole('button', { name: 'Close' }).tap()
  await app.clock.advance(50)

  // Switch to Previews tab
  await app.getByRole('tab', { name: 'Previews 2' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('Oled Dark Cards')).toExist()

  // Go back to Apps list and create a new app
  await app.getByRole('button', { name: 'Back' }).tap()
  await app.clock.advance(50)

  await app.getByRole('button', { name: 'Create new app' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('New App')).toExist()

  await app.getByRole('textbox', { name: 'App name' }).fill('Calm Timer')
  await app.clock.advance(50)
  await app.getByRole('button', { name: 'Create App' }).tap()
  await app.clock.advance(50)

  await expect(app.getByRole('button', { name: 'Update Calm Timer in Chat' })).toExist()
  await expect(app.getByText('calm-timer.disposabl.dev')).toExist()
})

test('Guides Instagram stories and full-screen Story Player work cleanly', async () => {
  const app = await open({ path: '/', width: 390, height: 844, appearance: 'dark' })

  await app.getByRole('button', { name: 'Guides' }).tap()
  await app.clock.advance(50)

  await expect(app.getByRole('button', { name: 'Play Your First App guide' })).toExist()
  await app.getByRole('button', { name: 'Open Your First App story' }).tap()
  await app.clock.advance(50)

  await expect(app.getByText('1 · Describe')).toExist()
  await app.getByRole('button', { name: 'Next slide' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('2 · Iterate')).toExist()

  await app.getByRole('button', { name: 'Close guide' }).tap()
  await app.clock.advance(50)
})

test('Desktop Split Workspace pairs Chat left with live App Detail right', async () => {
  const app = await open({ path: '/', width: 1280, height: 800, appearance: 'light' })

  await app.getByRole('button', { name: 'Open split workspace' }).tap()
  await app.clock.advance(50)

  await expect(app.getByRole('button', { name: 'Load earlier messages' })).toExist()
  await expect(app.getByRole('button', { name: 'iOS — OTA' })).toExist()

  await app.getByRole('button', { name: 'Close split view' }).tap()
  await app.clock.advance(50)
  await expect(app.getByText('What would you like to build?')).toExist()
})
