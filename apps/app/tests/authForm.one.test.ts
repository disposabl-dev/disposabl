import { expect, test } from 'one/test'
import {
  AUTH_ERROR_CODES,
  MIN_PASSWORD_LENGTH,
  authErrorText,
  authSubmitLabel,
  canSubmit,
  isAuthErrorCode,
} from '../lib/authForm'

test('authErrorText maps every Exact error code to non-empty English', async () => {
  await expect(AUTH_ERROR_CODES.length).toBe(19)
  for (const code of AUTH_ERROR_CODES) {
    const text = authErrorText(code)
    await expect(text.length > 0).toBe(true)
    await expect(isAuthErrorCode(code)).toBe(true)
  }
})

test('authErrorText falls back to the default sign-in error for unknown codes', async () => {
  await expect(authErrorText('no-such-code')).toBe('Could not sign in. Try again.')
  await expect(authErrorText('')).toBe('Could not sign in. Try again.')
  await expect(isAuthErrorCode('no-such-code')).toBe(false)
  await expect(isAuthErrorCode('Authentication is not available yet.')).toBe(false)
})

test('authErrorText copies the Exact strings for key codes', async () => {
  await expect(authErrorText('invalid-credentials')).toBe('Check your username and password.')
  await expect(authErrorText('username-taken')).toBe('That username is unavailable.')
  await expect(authErrorText('rate-limited')).toBe('Too many attempts. Wait a minute and try again.')
  await expect(authErrorText('google-cancelled-web')).toBe(
    'Google sign-in cancelled. You can close the Google window.',
  )
  await expect(authErrorText('desktop-expired')).toBe('That sign-in request expired. Try again.')
})

test('canSubmit requires ready auth, no busy state, and non-blank fields', async () => {
  const base = { username: 'vivek', password: 'hunter2', authReady: true, busy: false, creating: false }
  await expect(canSubmit(base)).toBe(true)
  await expect(canSubmit({ ...base, authReady: false })).toBe(false)
  await expect(canSubmit({ ...base, busy: true })).toBe(false)
  await expect(canSubmit({ ...base, username: '' })).toBe(false)
  await expect(canSubmit({ ...base, username: '   ' })).toBe(false)
  await expect(canSubmit({ ...base, password: '' })).toBe(false)
  // Username is trimmed for the blank check but padding alone passes.
  await expect(canSubmit({ ...base, username: ' vivek ' })).toBe(true)
})

test('canSubmit enforces the minimum password length only when creating', async () => {
  const base = { username: 'vivek', authReady: true, busy: false }
  await expect(MIN_PASSWORD_LENGTH).toBe(8)
  await expect(canSubmit({ ...base, password: 'short', creating: false })).toBe(true)
  await expect(canSubmit({ ...base, password: 'short', creating: true })).toBe(false)
  await expect(canSubmit({ ...base, password: '1234567', creating: true })).toBe(false)
  await expect(canSubmit({ ...base, password: '12345678', creating: true })).toBe(true)
})

test('authSubmitLabel mirrors Exact Continue / Create account / pending', async () => {
  await expect(authSubmitLabel({ creating: false, busy: false })).toBe('Continue')
  await expect(authSubmitLabel({ creating: true, busy: false })).toBe('Create account')
  await expect(authSubmitLabel({ creating: false, busy: true })).toBe('Please wait…')
  await expect(authSubmitLabel({ creating: true, busy: true })).toBe('Please wait…')
})
