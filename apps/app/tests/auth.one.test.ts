import { expect, test } from 'one/test'
import { isAuthenticationEnabledValue } from '../lib/auth'

test('authentication is enabled only by the exact string true', async () => {
  await expect(isAuthenticationEnabledValue('true')).toBe(true)
  await expect(isAuthenticationEnabledValue('false')).toBe(false)
  await expect(isAuthenticationEnabledValue('1')).toBe(false)
  await expect(isAuthenticationEnabledValue('TRUE')).toBe(false)
  await expect(isAuthenticationEnabledValue('')).toBe(false)
  await expect(isAuthenticationEnabledValue(undefined)).toBe(false)
})
