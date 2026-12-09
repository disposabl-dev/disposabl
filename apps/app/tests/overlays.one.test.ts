import { expect, open, test } from 'one/test'
import {
  MAX_FEEDBACK_ATTACHMENTS,
  validateFeedback,
  type FeedbackAttachment,
} from '../lib/feedback'

function attachment(name: string): FeedbackAttachment {
  return { name, uri: `file://${name}` }
}

test('validateFeedback accepts a valid bug report', () => {
  expect(validateFeedback({ kind: 'bug', description: 'It crashed', attachments: [] })).toBe(null)
  expect(
    validateFeedback({
      kind: 'feedback',
      description: 'Nice app',
      attachments: [attachment('a.png'), attachment('b.png')],
    }),
  ).toBe(null)
})

test('validateFeedback rejects empty and over-long descriptions', () => {
  expect(validateFeedback({ kind: 'bug', description: '', attachments: [] }) !== null).toBe(true)
  expect(validateFeedback({ kind: 'bug', description: '   ', attachments: [] }) !== null).toBe(true)
  expect(
    validateFeedback({ kind: 'feedback', description: 'x'.repeat(16001), attachments: [] }) !==
      null,
  ).toBe(true)
  expect(
    validateFeedback({ kind: 'feedback', description: 'x'.repeat(16000), attachments: [] }),
  ).toBe(null)
})

test('validateFeedback caps attachments at five', () => {
  const five = Array.from({ length: MAX_FEEDBACK_ATTACHMENTS }, (_, i) => attachment(`f${i}.png`))
  const six = [...five, attachment('extra.png')]
  expect(validateFeedback({ kind: 'bug', description: 'hi', attachments: five })).toBe(null)
  expect(validateFeedback({ kind: 'bug', description: 'hi', attachments: six }) !== null).toBe(true)
})

test('consent shows the expired state without a request id', async () => {
  const app = await open('/consent')
  await expect(app.getByRole('heading', { name: 'Connect to Disposabl Exact' })).toExist()
  await expect(app.getByTestId('consent-expired')).toExist()
})
