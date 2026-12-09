// Auth form logic — PURE helpers only (no `one` runtime imports, so the
// test bundler can import this module directly; see lib/prefs.ts).
//
// Ported from Exact:
// - authErrorText: welcome.contract authErrorText() branches, with copy
//   from apps/apps/strings/en.json auth.error.* / auth.passwordHint.
// - canSubmit: welcome.contract AuthSheetContent derive
//   (`not authBusy and username.trim() != "" and password != ""`), plus a
//   minimum password length when creating an account. Exact's server-side
//   password policy lives behind its auth operation (apps/apps/auth.ts
//   maps PASSWORD_TOO_SHORT -> 'password-short'); locally we mirror it
//   simply with MIN_PASSWORD_LENGTH below.
//
// Note: Exact's password-short message text (auth.passwordHint) says
// "at least 15 characters" verbatim, while the local creating-mode rule
// here is >= MIN_PASSWORD_LENGTH (8). The message is copied verbatim for
// parity with server-returned codes; align the constant when the real
// auth backend lands.

export const MIN_PASSWORD_LENGTH = 8

const AUTH_ERROR_TEXT: Record<string, string> = {
  'session-check': 'Could not check your session. Try again.',
  'session-update': 'Could not update your session. Try again.',
  'rate-limited': 'Too many attempts. Wait a minute and try again.',
  'invalid-credentials': 'Check your username and password.',
  'username-taken': 'That username is unavailable.',
  'password-short': 'Use at least 15 characters for your password.',
  'password-common': 'Choose a less common password.',
  'username-invalid': 'Choose a shorter username using letters and numbers.',
  'password-invalid': 'Check your username and password length and try again.',
  'create-account': 'Could not create your account. Try again.',
  'delete-account': 'Could not delete your account. Try again.',
  'google-failed': 'Could not sign in with Google. Try again.',
  'google-cancelled': 'Google sign-in was cancelled.',
  'google-cancelled-web': 'Google sign-in cancelled. You can close the Google window.',
  'google-incomplete': 'Google sign-in was not completed.',
  'desktop-start': 'Could not start browser sign-in. Try again.',
  'desktop-expired': 'That sign-in request expired. Try again.',
  'desktop-approve': 'Could not finish desktop sign-in. Try again.',
  'sign-out': 'Could not sign out. Try again to end your session.',
}

const DEFAULT_AUTH_ERROR = 'Could not sign in. Try again.'

/** Every specific error code authErrorText maps (unknown codes use the default). */
export const AUTH_ERROR_CODES: readonly string[] = Object.keys(AUTH_ERROR_TEXT)

/** True when `code` is a specific auth error code (not free-form copy). */
export function isAuthErrorCode(code: string): boolean {
  return code in AUTH_ERROR_TEXT
}

/** Map an auth error code to plain English; unknown codes get the default sign-in error. */
export function authErrorText(code: string): string {
  return AUTH_ERROR_TEXT[code] ?? DEFAULT_AUTH_ERROR
}

export interface AuthSubmitState {
  username: string
  password: string
  authReady: boolean
  busy: boolean
  creating: boolean
}

/**
 * Whether the password submit button is enabled: auth must be ready and
 * not busy, username non-blank (trimmed), password non-empty — and at
 * least MIN_PASSWORD_LENGTH characters when creating an account.
 */
export function canSubmit({ username, password, authReady, busy, creating }: AuthSubmitState): boolean {
  if (!authReady || busy) return false
  if (username.trim() === '') return false
  if (password === '') return false
  if (creating && password.length < MIN_PASSWORD_LENGTH) return false
  return true
}

/** Primary submit button label (Exact auth.continue / auth.create). */
export function authSubmitLabel({ creating, busy }: { creating: boolean; busy: boolean }): string {
  if (busy) return 'Please wait…'
  return creating ? 'Create account' : 'Continue'
}
