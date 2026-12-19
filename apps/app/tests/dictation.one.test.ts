import { expect, open, test } from 'one/test'

test('unified chat composer shows dictation button and handles unavailable speech cleanly', async () => {
  const app = await open({
    path: '/',
    width: 390,
    height: 844,
    appearance: 'dark',
  })

  await app.getByRole('button', { name: 'Open Studio' }).tap()
  await app.clock.advance(80)

  const mic = app.getByRole('button', { name: 'Dictate message' })
  await expect(mic).toExist()

  const input = app.getByRole('textbox', { name: 'Chat message' })
  await input.fill('Build a timer')

  await mic.tap()
  await app.clock.advance(80)

  // Unavailable speech surfaces quietly as a status toast without a bulky banner
  const status = app.getByRole('status')
  expect((await status.count()) > 0).toBe(true)

  await expect(app.getByRole('button', { name: 'Send message' })).toExist()
})

test('chat composer renders dictation button alongside attach and send', async () => {
  const app = await open({
    path: '/?tab=chat',
    width: 390,
    height: 844,
    appearance: 'light',
  })

  await expect(app.getByRole('button', { name: 'Dictate message' })).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()
  await expect(app.getByRole('button', { name: 'Send message' })).toExist()
})
