import { expect, open, test } from 'one/test'
import { formatElapsed } from '../lib/formatElapsed'
import {
  isSupportedAttachment,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE_BYTES,
} from '../lib/attachments'

test('the new-chat screen shows the empty state and composer', async () => {
  const app = await open('/')
  await expect(app.getByRole('textbox', { name: 'Message Disposabl' })).toExist()
  await expect(app.getByRole('button', { name: 'Send' })).toExist()
  await expect(app.getByRole('button', { name: 'Attach files' })).toExist()
  await expect(app.getByRole('button', { name: 'Chats' })).toExist()
  await expect(app.getByRole('heading')).toExist()
})

test('attachment validation mirrors the backend allowlist', async () => {
  await expect(isSupportedAttachment('image/png', 'photo.png')).toBe(true)
  await expect(isSupportedAttachment('image/svg+xml', 'logo.svg')).toBe(false)
  await expect(isSupportedAttachment('application/pdf', 'doc.pdf')).toBe(true)
  await expect(isSupportedAttachment('text/csv', 'data.csv')).toBe(true)
  await expect(isSupportedAttachment('video/mp4', 'clip.mp4')).toBe(false)
  await expect(isSupportedAttachment('application/octet-stream', 'notes.txt')).toBe(true)
  await expect(isSupportedAttachment('application/octet-stream', 'clip.mp4')).toBe(false)
  await expect(isSupportedAttachment(undefined, 'readme.md')).toBe(true)
  await expect(isSupportedAttachment(undefined, undefined)).toBe(false)
  await expect(MAX_ATTACHMENTS).toBe(10)
  await expect(MAX_ATTACHMENT_SIZE_BYTES).toBe(20 * 1024 * 1024)
})

test('work divider elapsed time formats seconds and minutes', async () => {
  await expect(formatElapsed(0)).toBe('0s')
  await expect(formatElapsed(45)).toBe('45s')
  await expect(formatElapsed(60)).toBe('1m 00s')
  await expect(formatElapsed(125)).toBe('2m 05s')
})
