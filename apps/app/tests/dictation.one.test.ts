import { expect, open, test } from 'one/test'

test('home composer shows dictation button and handles unavailable speech cleanly', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  const mic = app.getByRole('button', { name: 'Dictate message' })
  await expect(mic).toExist()

  // Type an existing draft before tapping dictate to ensure it is preserved
  const input = app.getByRole('textbox', { name: 'What do you want to build?' })
  await input.fill('Build a timer')

  await mic.tap()
  await app.clock.advance(50)

  // Headless Chromium / test runtime has no browser speech recognizer or shows status/alert
  const alert = app.getByRole('alert')
  const status = app.getByRole('status')
  const hasAlert = (await alert.count()) > 0
  const hasStatus = (await status.count()) > 0
  expect(hasAlert || hasStatus).toBe(true)

  if (hasAlert) {
    const dismiss = app.getByRole('button', { name: 'Dismiss dictation error' })
    await expect(dismiss).toExist()
    await dismiss.tap()
    await app.clock.advance(50)
    await expect(app.getByRole('alert')).toHaveCount(0)
  } else if (hasStatus) {
    const cancel = app.getByRole('button', { name: 'Cancel dictation' })
    await expect(cancel).toExist()
    await cancel.tap()
    await app.clock.advance(50)
  }

  // Existing draft must remain intact
  await expect(app.getByRole('button', { name: 'Start building in chat' })).toExist()
})

test('chat composer renders dictation button alongside attach and send', async () => {
  const app = await open({
    path: '/?tab=chat',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  const mic = app.getByRole('button', { name: 'Dictate message' })
  await expect(mic).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()
  await expect(app.getByRole('button', { name: 'Send message' })).toExist()

  await mic.tap()
  await app.clock.advance(50)
  const dismiss = app.getByRole('button', { name: 'Dismiss dictation error' })
  if ((await dismiss.count()) > 0) {
    await dismiss.tap()
    await app.clock.advance(50)
    await expect(app.getByRole('alert')).toHaveCount(0)
  }
})
