import { describe, expect, test } from 'bun:test'
import {
  extractEmailCode,
  mobileAuthDeepLink,
  parseMobileAuthDeepLink,
} from '../client/auth/client'
import { defaultAuthEmailFrom, emailSenderSettings, providerSettings } from '../server/auth/providers'

describe('email-password auth & recovery helpers', () => {
  test('extracts email codes from raw tokens, web URLs, and mobile deep links', () => {
    expect(extractEmailCode('abc_123-XYZ')).toBe('abc_123-XYZ')
    expect(extractEmailCode('  abc_123-XYZ  ')).toBe('abc_123-XYZ')
    expect(extractEmailCode('https://www.disposabl.dev/reset-password?code=tok_42')).toBe('tok_42')
    expect(extractEmailCode('disposabl://auth/validate-email?code=val%2B99&other=1')).toBe('val+99')
    expect(extractEmailCode('?code=query_only')).toBe('query_only')
    expect(extractEmailCode('')).toBe('')
  })

  test('round-trips mobile auth deep links for email verification and password reset', () => {
    const verifyUrl = mobileAuthDeepLink('validate-email', 'code_verify_1')
    expect(verifyUrl).toBe('disposabl://auth/validate-email?code=code_verify_1')
    expect(parseMobileAuthDeepLink(verifyUrl)).toEqual({
      flow: 'validate-email',
      code: 'code_verify_1',
    })

    const resetUrl = mobileAuthDeepLink('reset-password', 'code_reset_2')
    expect(resetUrl).toBe('disposabl://auth/reset-password?code=code_reset_2')
    expect(parseMobileAuthDeepLink(resetUrl)).toEqual({
      flow: 'reset-password',
      code: 'code_reset_2',
    })

    expect(parseMobileAuthDeepLink('disposabl://auth/callback?code=oauth')).toBeNull()
    expect(parseMobileAuthDeepLink('https://www.disposabl.dev/reset-password?code=web')).toBeNull()
    expect(parseMobileAuthDeepLink('disposabl://auth/reset-password')).toBeNull()
  })

  test('derives Resend sender address cleanly from production site URL or explicit override', () => {
    expect(defaultAuthEmailFrom('https://www.disposabl.dev')).toBe('Disposabl <auth@disposabl.dev>')
    expect(defaultAuthEmailFrom('http://localhost:3000')).toBe('Disposabl <auth@disposabl.dev>')

    const configured = emailSenderSettings(
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
      },
      'https://www.disposabl.dev',
    )
    expect(configured).toEqual({
      apiKey: 're_live_test',
      from: 'Disposabl <auth@disposabl.dev>',
      configured: true,
    })

    const customFrom = emailSenderSettings(
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
        AUTH_EMAIL_FROM: 'Disposabl Support <support@disposabl.dev>',
      },
      'https://www.disposabl.dev',
    )
    expect(customFrom.from).toBe('Disposabl Support <support@disposabl.dev>')

    const settings = providerSettings(
      {
        CONVEX_SITE_URL: 'https://www.disposabl.dev',
        RESEND_API_KEY: 're_live_test',
      },
      true,
    )
    expect(settings.email).toBe(true)
  })
})
