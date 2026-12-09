import { expect, open, test } from 'one/test'
import { formatElapsed } from '../lib/formatElapsed'

test('the new-chat screen shows the empty state and composer', async () => {
  const app = await open('/')
  await expect(app.getByRole('textbox', { name: 'Message Disposabl' })).toExist()
  await expect(app.getByRole('button', { name: 'Send' })).toExist()
  await expect(app.getByRole('heading')).toExist()
})

test('work divider elapsed time formats seconds and minutes', async () => {
  await expect(formatElapsed(0)).toBe('0s')
  await expect(formatElapsed(45)).toBe('45s')
  await expect(formatElapsed(60)).toBe('1m 00s')
  await expect(formatElapsed(125)).toBe('2m 05s')
})
