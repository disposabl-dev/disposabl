import { describe, expect, test } from 'bun:test'
import { computeErrorFingerprint } from '../client/feedback/errorReporter'
import { computeFeedbackFingerprint, publishToGitHub, scrubSecrets } from '../server/feedback'

describe('GitHub-Issues error & feedback loop (zero extra DB tables)', () => {
  test('normalizes volatile IDs/line numbers into stable fingerprints', async () => {
    const a = await computeFeedbackFingerprint({
      kind: 'bug',
      platform: 'ios',
      message: 'TypeError: Cannot read id 550e8400-e29b-41d4-a716-446655440000 at app.js:42:19',
    })
    const b = await computeFeedbackFingerprint({
      kind: 'bug',
      platform: 'ios',
      message: 'TypeError: Cannot read id 11111111-2222-3333-4444-555555555555 at app.js:99:4',
    })
    expect(a).toBe(b)
    expect(a).toMatch(/^[a-f0-9]{16}$/)

    const c1 = computeErrorFingerprint('Null reference 123456', 'Error\n at render (App.tsx:10:5)', 'android')
    const c2 = computeErrorFingerprint('Null reference 987654', 'Error\n at render (App.tsx:88:12)', 'android')
    expect(c1).toBe(c2)
  })

  test('scrubs tokens and local usernames before creating GitHub issues', () => {
    const cleaned = scrubSecrets('Bearer secret_token_1234567890 in /Users/alice/app/file.ts?key=supersecret')
    expect(cleaned).not.toContain('secret_token_1234567890')
    expect(cleaned).not.toContain('alice')
    expect(cleaned).not.toContain('supersecret')
  })

  test('deduplicates open GitHub issues by fingerprint comment instead of creating duplicates', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method, body })
      if (url.includes('/search/issues')) {
        return Response.json({ items: [{ number: 77, html_url: 'https://github.com/acme/app/issues/77' }] })
      }
      if (url.endsWith('/issues/77/comments')) {
        return Response.json({ id: 999 })
      }
      return Response.json({ number: 78, html_url: 'https://github.com/acme/app/issues/78' })
    }) as typeof fetch

    const res = await publishToGitHub(
      'tok',
      'acme',
      'app',
      {
        reportId: 'fb_test_1',
        title: '[Runtime Error] Crash on checkout',
        body: 'Stack trace here',
        labels: ['bug', 'crash', 'source:runtime'],
        fingerprint: 'abcdef0123456789',
        attachments: [],
      },
      mockFetch,
    )

    expect(res).toEqual({
      issueNumber: 77,
      issueUrl: 'https://github.com/acme/app/issues/77',
      deduplicated: true,
    })
    expect(calls.some((c) => c.url.includes('/issues/77/comments') && c.method === 'POST')).toBe(true)
    expect(calls.some((c) => c.url.endsWith('/repos/acme/app/issues') && c.method === 'POST')).toBe(false)
  })
})
