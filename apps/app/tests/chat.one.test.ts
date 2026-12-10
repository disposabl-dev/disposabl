import { expect, open, test } from 'one/test'
import { formatElapsed } from '../lib/formatElapsed'
import {
  isSupportedAttachment,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_SIZE_BYTES,
} from '../lib/attachments'

test('signed-out users can open signup and cannot access the composer', async () => {
  const app = await open('/')
  await expect(app.getByRole('heading', { name: 'Sign in' })).toExist()
  await expect(await app.getByRole('textbox', { name: 'Message Disposabl' }).count()).toBe(0)
  await app.getByRole('button', { name: 'Need an account? Create one' }).tap()
  await expect(app.getByRole('heading', { name: 'Create account' })).toExist()
  await expect(app.getByRole('textbox', { name: 'Username' })).toExist()
  await expect(app.getByRole('textbox', { name: 'Password' })).toExist()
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
