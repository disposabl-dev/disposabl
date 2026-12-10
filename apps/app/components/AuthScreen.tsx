import { useState } from 'react'
import { useSignInWithUsernamePassword, useSignUpWithUsernamePassword } from '@convex-dev/auth/methods/username-password/react'
import { DEFAULT_MIN_PASSWORD_LENGTH } from '@convex-dev/auth/methods/username-password'
import { signInWithUsernamePasswordRef, signUpWithUsernamePasswordRef } from '../lib/auth'

const titleStyle = {
  margin: '0 0 8px',
  fontSize: 28,
  lineHeight: '34px',
} satisfies One.CSSProperties

const hintStyle = {
  margin: '0 0 20px',
  fontSize: 15,
  lineHeight: '20px',
  color: 'light-dark(#444, #d4d4d8)',
} satisfies One.CSSProperties

const labelStyle = {
  display: 'block',
  fontSize: 15,
  fontWeight: 600,
  lineHeight: '20px',
  marginTop: 16,
  marginBottom: 6,
} satisfies One.CSSProperties

const inputStyle = {
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 48,
  padding: '10px 14px',
  borderRadius: 12,
  border: '1px solid light-dark(#d4d4d8, #48484a)',
  fontFamily: 'inherit',
  fontSize: 17,
  lineHeight: '24px',
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#fff, #2c2c2e)',
} satisfies One.CSSProperties

const buttonStyle = {
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#eee, #3a3a3c)',
  border: 0,
  borderRadius: 12,
  minHeight: 48,
  minWidth: 64,
  padding: '10px 16px',
  fontFamily: 'inherit',
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
} satisfies One.CSSProperties

const primaryButtonStyle = {
  ...buttonStyle,
  marginTop: 24,
  width: '100%',
  color: '#fff',
  backgroundColor: '#111111',
} satisfies One.CSSProperties

const linkButtonStyle = {
  ...buttonStyle,
  marginTop: 16,
  minHeight: 44,
  backgroundColor: 'transparent',
  fontWeight: 400,
} satisfies One.CSSProperties

const errorStyle = {
  marginTop: 16,
  padding: '10px 16px',
  borderRadius: 12,
  fontSize: 15,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'light-dark(#7f1d1d, #fecaca)',
  backgroundColor: 'light-dark(rgba(220, 38, 38, 0.12), rgba(248, 113, 113, 0.18))',
} satisfies One.CSSProperties

type FlowFailure = {
  userError: {
    error: string
    minimumLength?: number
    maximumLength?: number
    retryAfterMs?: number
    cause?: unknown
  }
}

function errorMessage(failure: FlowFailure): string {
  const { error, minimumLength, maximumLength, retryAfterMs, cause } = failure.userError
  switch (error) {
    case 'INVALID_CREDENTIALS':
    case 'USER_NOT_FOUND':
      return 'Incorrect username or password.'
    case 'USERNAME_TAKEN':
      return 'That username is already taken. Try signing in instead.'
    case 'USERNAME_TOO_SHORT':
      return `Username must be at least ${minimumLength ?? 1} characters.`
    case 'USERNAME_TOO_LONG':
      return `Username must be at most ${maximumLength ?? 64} characters.`
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
      return 'Username cannot start or end with a space.'
    case 'USERNAME_HAS_INVALID_CHARACTERS':
      return 'Username can only contain letters, numbers, dots, underscores, and hyphens.'
    case 'PASSWORD_TOO_SHORT':
      return `Password must be at least ${minimumLength ?? DEFAULT_MIN_PASSWORD_LENGTH} characters.`
    case 'PASSWORD_TOO_LONG':
      return `Password must be at most ${maximumLength ?? 128} characters.`
    case 'PASSWORD_TOO_COMMON':
      return 'That password is too common. Choose a less guessable one.'
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return 'Password cannot start or end with a space.'
    case 'RATE_LIMITED': {
      const seconds = Math.max(1, Math.ceil((retryAfterMs ?? 1000) / 1000))
      return `Too many attempts. Try again in ${seconds}s.`
    }
    case 'OTHER_ERROR':
      // The backend throws this while DISPOSABL_AUTHENTICATION is off on the
      // deployment (packages/backend/convex/authSettings.ts).
      return cause instanceof Error && cause.message.includes('not enabled')
        ? 'Authentication is not enabled on this deployment.'
        : 'Something went wrong. Check your connection and try again.'
    default:
      return 'Something went wrong. Please try again.'
  }
}

export default function AuthScreen() {
  const { signIn, pending: signingIn } = useSignInWithUsernamePassword({
    signInWithUsernamePassword: signInWithUsernamePasswordRef,
  })
  const { signUp, pending: signingUp } = useSignUpWithUsernamePassword({
    signUpWithUsernamePassword: signUpWithUsernamePasswordRef,
  })
  const [mode, setMode] = useState<'signIn' | 'signUp'>('signIn')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const pending = signingIn || signingUp

  async function submit() {
    if (pending) return
    setError('')
    const trimmedUsername = username.trim()
    if (!trimmedUsername) {
      setError('Enter a username.')
      return
    }
    if (!password) {
      setError('Enter a password.')
      return
    }
    const result =
      mode === 'signIn'
        ? await signIn({ username: trimmedUsername, password })
        : await signUp({ username: trimmedUsername, password })
    if (result.status !== 'complete') {
      setError(errorMessage(result))
    }
    // On success ConvexAuthProvider adopts the session and AuthGate swaps
    // this screen for the app.
  }

  return (
    <section style={{ width: '100%', maxWidth: 380 }} aria-label="Sign in">
      <h1 style={titleStyle}>{mode === 'signIn' ? 'Sign in' : 'Create account'}</h1>
      <p style={hintStyle}>
        {mode === 'signIn'
          ? 'Sign in with your Disposabl username and password.'
          : `Choose a username and a password of at least ${DEFAULT_MIN_PASSWORD_LENGTH} characters.`}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label style={labelStyle} htmlFor="disposabl-username">
          Username
        </label>
        <input
          id="disposabl-username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          disabled={pending}
          value={username}
          onChange={(event) => setUsername(event.currentTarget.value)}
          style={inputStyle}
        />
        <label style={labelStyle} htmlFor="disposabl-password">
          Password
        </label>
        <input
          id="disposabl-password"
          name="password"
          type="password"
          autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
          required
          disabled={pending}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          style={inputStyle}
        />
        {error ? (
          <div role="alert" aria-live="polite" style={errorStyle}>
            {error}
          </div>
        ) : null}
        <button
          type="button"
          style={primaryButtonStyle}
          disabled={pending}
          onClick={() => void submit()}
        >
          {pending ? 'Please wait…' : mode === 'signIn' ? 'Sign in' : 'Create account'}
        </button>
      </form>
      <button
        type="button"
        style={linkButtonStyle}
        disabled={pending}
        onClick={() => {
          setMode(mode === 'signIn' ? 'signUp' : 'signIn')
          setError('')
        }}
      >
        {mode === 'signIn' ? 'Need an account? Create one' : 'Already have an account? Sign in'}
      </button>
    </section>
  )
}
