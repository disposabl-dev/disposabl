import { expect, open, test } from 'one/test'
import { MAX_DRAFT_CHARS, formatClockTime, isSendable } from '../lib/chat'

test('new chat shows the build heading, composer textbox, and Attach/Send buttons', async () => {
  const app = await open('/chat')
  await expect(app.getByRole('heading')).toExist()
  await expect(
    app.getByRole('textbox', { name: 'Describe what you want to build' }),
  ).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()
  await expect(app.getByRole('button', { name: 'Send' })).toExist()
})

test('app chat shows a heading', async () => {
  const app = await open('/apps/sample/chat')
  await expect(app.getByRole('heading')).toExist()
  await expect(app.getByRole('textbox', { name: 'Message Disposabl' })).toExist()
})

test('formatClockTime formats valid timestamps and guards invalid ones', async () => {
  const text = formatClockTime(new Date(2026, 0, 15, 9, 41).getTime())
  await expect(text.length > 0).toBe(true)
  await expect(text.includes(':')).toBe(true)
  await expect(formatClockTime(Number.NaN)).toBe('')
  await expect(formatClockTime(Number.POSITIVE_INFINITY)).toBe('')
  await expect(formatClockTime(Number.NEGATIVE_INFINITY)).toBe('')
})

test('isSendable enforces trim, busy, and the 32000-char Exact maxlength', async () => {
  await expect(MAX_DRAFT_CHARS).toBe(32000)
  await expect(isSendable('hello', false)).toBe(true)
  await expect(isSendable('  hello  ', false)).toBe(true)
  await expect(isSendable('', false)).toBe(false)
  await expect(isSendable('   \n\t ', false)).toBe(false)
  await expect(isSendable('hello', true)).toBe(false)
  await expect(isSendable('a'.repeat(32000), false)).toBe(true)
  await expect(isSendable('a'.repeat(32001), false)).toBe(false)
  // Length counts the raw draft, whitespace padding included.
  await expect(isSendable(` ${'a'.repeat(32000)}`, false)).toBe(false)
})
