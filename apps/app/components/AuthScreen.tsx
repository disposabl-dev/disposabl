import { One, Link } from 'one'
import { Dialog } from 'one/ui'
import { useConvexAuth } from 'convex/react'
import { useContext, createContext, useEffect, type ReactNode } from 'react'
import { Icon, Mark } from './Icon'
import { feedback } from '../lib/feedback'
import { useState } from 'react'
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from '@convex-dev/auth/methods/username-password/react'
import { DEFAULT_MIN_PASSWORD_LENGTH } from '@convex-dev/auth/methods/username-password'
import { signInWithUsernamePasswordRef, signUpWithUsernamePasswordRef } from '../lib/auth'

type Intent = 'account' | 'send'
const SignInContext = createContext<{ open: boolean; requestSignIn: (intent: Intent) => void }>({
  open: false,
  requestSignIn: () => {},
})
export const useSignInPanel = () => useContext(SignInContext)

export function SignInProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useConvexAuth()
  const [intent, setIntent] = useState<Intent>()
  useEffect(() => {
    if (isAuthenticated) setIntent(undefined)
  }, [isAuthenticated])
  const open = !!intent && !isAuthenticated
  return (
    <SignInContext.Provider
      value={{
        open,
        requestSignIn: (value) => {
          feedback('impact')
          setIntent(value)
        },
      }}
    >
      {children}
      {open && One.platform === 'macos' && <div aria-hidden="true" className="mac-dimmer" />}
      <Dialog.Root
        presentation="adaptive"
        open={open}
        onOpenChange={(value) => {
          if (!value) setIntent(undefined)
        }}
      >
        <Dialog.Viewport>
          <Dialog.Backdrop className="login-backdrop" />
          <Dialog.Popup className="login-popup">
            {open && <AuthScreen sending={intent === 'send'} close={() => setIntent(undefined)} />}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Root>
    </SignInContext.Provider>
  )
}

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
  const { error, minimumLength, maximumLength, retryAfterMs } = failure.userError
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
    default:
      return 'Something went wrong. Please try again.'
  }
}

export default function AuthScreen({ sending, close }: { sending?: boolean; close?: () => void }) {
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
    try {
      const result =
        mode === 'signIn'
          ? await signIn({ username: trimmedUsername, password })
          : await signUp({ username: trimmedUsername, password })
      if (result.status !== 'complete') {
        feedback('error')
        setError(errorMessage(result))
      } else feedback('success')
    } catch {
      feedback('error')
      setError('Couldn’t connect. Please try again.')
    }
  }

  const title = mode === 'signIn' ? 'Continue to Disposabl' : 'Create an account'
  return (
    <section className={One.platform === 'macos' ? 'login mac-login' : 'login'} aria-label={title}>
      {close ? (
        <button
          type="button"
          className="login-close"
          disabled={pending}
          aria-label={sending ? 'Back to your idea' : 'Close'}
          onClick={close}
        >
          <Icon name="close" />
        </button>
      ) : (
        <Link href="/" className="login-close" aria-label="Close">
          <Icon name="close" />
        </Link>
      )}
      <div className="login-title">
        <Mark size={38} />
        {close ? (
          <Dialog.Title className="login-heading">{title}</Dialog.Title>
        ) : (
          <h1 className="login-heading">{title}</h1>
        )}
        {mode === 'signUp' ? (
          <p>Use at least {DEFAULT_MIN_PASSWORD_LENGTH} characters for your password.</p>
        ) : (
          sending && (
            <p>Sign in to send your idea. Your text and files will be here when you return.</p>
          )
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label htmlFor="disposabl-username">Username</label>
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
          className="login-field"
        />
        <label htmlFor="disposabl-password">Password</label>
        <input
          id="disposabl-password"
          name="password"
          type="password"
          autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
          required
          disabled={pending}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          className="login-field"
        />
        {error ? (
          <div role="alert" aria-live="polite" className="login-error">
            {error}
          </div>
        ) : null}
        <button
          type={One.platform === 'web' ? 'submit' : 'button'}
          onClick={One.platform === 'web' ? undefined : () => void submit()}
          className="login-primary"
          disabled={pending || !username.trim() || !password}
        >
          {pending ? 'Please wait…' : mode === 'signIn' ? 'Continue' : 'Create account'}
        </button>
      </form>
      <button
        type="button"
        className="login-toggle"
        disabled={pending}
        onClick={() => {
          feedback('selection')
          setMode(mode === 'signIn' ? 'signUp' : 'signIn')
          setError('')
        }}
      >
        {mode === 'signIn' ? 'Create an account' : 'Back to sign in'}
      </button>
    </section>
  )
}
