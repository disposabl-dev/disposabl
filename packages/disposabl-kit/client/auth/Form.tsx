import './auth.css'
import googleMark from './google.png'
import { DEFAULT_MIN_PASSWORD_LENGTH } from '@convex-dev/auth/methods/username-password'
import { useAuthActions } from '@convex-dev/auth/react'
import { useMutation, useQuery } from 'convex/react'
import { useReducedMotion } from 'one'
import { AlertDialog, Button, Field, Form, Input, Spinner } from 'one/ui'
import { useId, useState, type ReactNode } from 'react'
import { api as backendApi } from '../../../backend/convex/_generated/api'
import { paymentsEnabled, project } from '../../features'
import { Payments } from '../payments/Payments'
import type { AuthApi, Mode, Social } from './client'

type Props = {
  mode: Mode
  onMode: (mode: Mode) => void
  agreement?: ReactNode
  waiting?: boolean
  unavailable?: string
}

function message(error: {
  error: string
  retryAfterMs?: number
  minimumLength?: number
  maximumLength?: number
}) {
  switch (error.error) {
    case 'USERNAME_TAKEN':
      return 'That username is taken. Try another one.'
    case 'USERNAME_TOO_SHORT':
      return 'Enter a username.'
    case 'USERNAME_TOO_LONG':
      return 'Choose a shorter username.'
    case 'USERNAME_HAS_INVALID_CHARACTERS':
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
      return 'Check your username for spaces or special characters.'
    case 'PASSWORD_TOO_SHORT':
      return 'Use at least ' + error.minimumLength + ' characters.'
    case 'PASSWORD_TOO_LONG':
      return 'Use at most ' + error.maximumLength + ' characters.'
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return 'Remove spaces at the start or end of the password.'
    case 'PASSWORD_TOO_COMMON':
      return 'This password is too common. Choose a less predictable one.'
    case 'RATE_LIMITED':
      return (
        'Too many attempts. Try again in ' +
        Math.ceil((error.retryAfterMs ?? 1000) / 1000) +
        ' seconds.'
      )
    case 'NOT_LOGGED_IN':
      return 'Your session has ended. Sign in again.'
    default:
      return 'Check your username and password and try again.'
  }
}

function Eye({ visible }: { visible: boolean }) {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {visible ? (
        <path d="M3 3l18 18M9.4 5.4A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 4M6 6.8A17 17 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5.2-1.5M10 10a3 3 0 0 0 4.2 4.2" />
      ) : (
        <>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx={12} cy={12} r={3} />
        </>
      )}
    </svg>
  )
}

function PasswordField({
  name,
  value,
  onChange,
  disabled,
  signup,
}: {
  name: 'password' | 'current-password' | 'new-password'
  value: string
  onChange: (value: string) => void
  disabled: boolean
  signup?: boolean
}) {
  const [visible, setVisible] = useState(false)
  const label =
    name === 'password' ? 'Password' : name === 'new-password' ? 'New password' : 'Current password'
  const hintId = useId()
  const newPassword = signup || name === 'new-password'
  const hint = 'At least ' + DEFAULT_MIN_PASSWORD_LENGTH + ' characters'
  return (
    <Field.Root className="auth-field" name={name}>
      <div className="auth-password-label">
        <Field.Label>{label}</Field.Label>
        {name !== 'current-password' && (
          <span
            id={hintId}
            className="auth-hint"
            aria-hidden={!newPassword}
            style={{ opacity: newPassword ? 1 : 0 }}
          >
            {hint}
          </span>
        )}
      </div>
      <div className="auth-secret">
        <Input
          className="auth-input"
          type={visible ? 'text' : 'password'}
          aria-describedby={newPassword ? hintId : undefined}
          autoComplete={newPassword ? 'new-password' : 'current-password'}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={label}
          required
          disabled={disabled}
          value={value}
          onValueChange={onChange}
        />
        <Button
          className="auth-eye"
          aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}
          onClick={() => setVisible(!visible)}
        >
          <Eye visible={visible} />
        </Button>
      </div>
    </Field.Root>
  )
}

export function Credentials({
  mode,
  onMode,
  agreement,
  submit,
  social,
  waiting,
  unavailable,
}: Props & {
  submit?: (username: string, password: string) => Promise<string | undefined>
  social?: Social
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const signup = mode === 'sign-up'
  const reduced = useReducedMotion()
  const inputsDisabled = !submit || pending || !!unavailable
  const actionsDisabled = inputsDisabled || waiting
  const ready =
    !actionsDisabled &&
    !!username.trim() &&
    [...password].length >= (signup ? DEFAULT_MIN_PASSWORD_LENGTH : 1)
  const hasSocial = social?.google || social?.apple
  const alert = error || unavailable || social?.error

  async function run(action: () => Promise<string | void>) {
    if (actionsDisabled) return
    setError(undefined)
    setPending(true)
    try {
      const failure = await action()
      if (failure) setError(failure)
    } catch {
      setError('Couldn’t sign in. Please try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="auth-body auth-credentials">
      <h2>Continue to {project.name}</h2>
      {hasSocial && (
        <>
          {social.google && (
            <Button
              className="auth-social auth-provider"
              disabled={actionsDisabled}
              onClick={() => run(() => social.signIn('google'))}
            >
              <img width={20} height={20} src={googleMark} alt="" />
              Continue with Google
            </Button>
          )}
          {social.apple && (
            <Button
              className="auth-social auth-provider"
              disabled={actionsDisabled}
              onClick={() => run(() => social.signIn('apple'))}
            >
              <svg width={20} height={20} viewBox="18 15 20 21" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M28.2226562,20.3846154 C29.0546875,20.3846154 30.0976562,19.8048315 30.71875,19.0317864 C31.28125,18.3312142 31.6914062,17.352829 31.6914062,16.3744437 C31.6914062,16.2415766 31.6796875,16.1087095 31.65625,16 C30.7304687,16.0362365 29.6171875,16.640178 28.9492187,17.4494596 C28.421875,18.06548 27.9414062,19.0317864 27.9414062,20.0222505 C27.9414062,20.1671964 27.9648438,20.3121424 27.9765625,20.3604577 C28.0351562,20.3725366 28.1289062,20.3846154 28.2226562,20.3846154 Z M25.2929688,35 C26.4296875,35 26.9335938,34.214876 28.3515625,34.214876 C29.7929688,34.214876 30.109375,34.9758423 31.375,34.9758423 C32.6171875,34.9758423 33.4492188,33.792117 34.234375,32.6325493 C35.1132812,31.3038779 35.4765625,29.9993643 35.5,29.9389701 C35.4179688,29.9148125 33.0390625,28.9122695 33.0390625,26.0979021 C33.0390625,23.6579784 34.9140625,22.5588048 35.0195312,22.474253 C33.7773438,20.6382708 31.890625,20.5899555 31.375,20.5899555 C29.9804688,20.5899555 28.84375,21.4596313 28.1289062,21.4596313 C27.3554688,21.4596313 26.3359375,20.6382708 25.1289062,20.6382708 C22.8320312,20.6382708 20.5,22.5950413 20.5,26.2911634 C20.5,28.5861411 21.3671875,31.013986 22.4335938,32.5842339 C23.3476562,33.9129053 24.1445312,35 25.2929688,35 Z"
                />
              </svg>
              Continue with Apple
            </Button>
          )}
          <div className="auth-divider">
            <div />
            or
            <div />
          </div>
        </>
      )}
      <Form.Root
        onFormSubmit={() => {
          if (ready && submit) void run(() => submit(username, password))
        }}
      >
        <Field.Root className="auth-field" name="username">
          <Field.Label>Username</Field.Label>
          <Input
            className="auth-input"
            placeholder="Username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={inputsDisabled}
            value={username}
            onValueChange={setUsername}
          />
        </Field.Root>
        <PasswordField
          key={mode}
          name="password"
          value={password}
          onChange={setPassword}
          signup={signup}
          disabled={inputsDisabled}
        />
        {alert && <p role="alert">{alert}</p>}
        <Form.Submit className="auth-primary" disabled={!ready} aria-busy={pending}>
          {signup ? 'Create account' : 'Continue'}
          {pending && !reduced && (
            <span className="auth-spinner">
              <Spinner aria-label={signup ? 'Creating account' : 'Signing in'} />
            </span>
          )}
        </Form.Submit>
      </Form.Root>
      <div className="auth-switch">
        <Button
          className="auth-link"
          data-choice={signup ? 'sign-in' : 'sign-up'}
          disabled={pending}
          onClick={() => {
            setPassword('')
            setError(undefined)
            onMode(signup ? 'sign-in' : 'sign-up')
          }}
        >
          {signup ? 'Back to sign in' : 'Create an account'}
        </Button>
      </div>
      {agreement}
    </div>
  )
}

export function AuthForm({ api, social, ...props }: Props & { api: AuthApi; social?: Social }) {
  const { setSession } = useAuthActions()
  const signIn = useMutation(api.signInWithUsernamePassword)
  const signUp = useMutation(api.signUpWithUsernamePassword)
  return (
    <Credentials
      {...props}
      social={social}
      submit={async (username, password) => {
        const authenticate = props.mode === 'sign-up' ? signUp : signIn
        const result = await authenticate({ username, password })
        if (result.status === 'error') return message(result.userError)
        await setSession(result.tokens)
      }}
    />
  )
}

function maskIdentity(value: string) {
  const at = value.indexOf('@')
  if (at > 1) return `${value[0]}••••${value.slice(at)}`
  if (value.length > 3) return `${value.slice(0, 2)}••••`
  return '••••'
}

export function Account({
  api,
  desktop = false,
  onFeedback,
}: {
  api: AuthApi
  desktop?: boolean
  onFeedback?: () => void
}) {
  const account = useQuery(api.account)
  const { signOut } = useAuthActions()
  const changePassword = useMutation(api.changePassword)
  const deleteAccountMutation = useMutation(backendApi.users.deleteAccount)
  const [changing, setChanging] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [revealIdentity, setRevealIdentity] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [changed, setChanged] = useState(false)

  function clear() {
    setCurrent('')
    setNext('')
    setError(undefined)
    setChanging(false)
  }

  const canSave = !pending && !!current && [...next].length >= DEFAULT_MIN_PASSWORD_LENGTH

  async function leave() {
    if (pending) return
    setPending(true)
    try {
      await signOut()
    } catch {
      setError('Couldn’t sign out. Try again.')
      setPending(false)
    }
  }

  async function save() {
    if (!canSave) return
    setPending(true)
    setError(undefined)
    try {
      const result = await changePassword({
        currentPassword: current,
        newPassword: next,
        signOutOtherSessions: true,
      })
      if (result.success) {
        clear()
        setChanged(true)
      } else {
        setError(
          result.userError.error === 'INVALID_CREDENTIALS'
            ? 'Incorrect current password.'
            : message(result.userError),
        )
      }
    } catch {
      setError('Couldn’t update your password. Try again.')
    } finally {
      setPending(false)
    }
  }

  async function removeAccount() {
    if (pending) return
    setPending(true)
    setError(undefined)
    try {
      await deleteAccountMutation({})
      await signOut().catch(() => {})
      setConfirmDelete(false)
      setPending(false)
    } catch {
      setError('Couldn’t delete your account. Try again.')
      setPending(false)
    }
  }

  return (
    <div className="auth-body">
      <h2>{changing ? 'Change password' : 'Your account'}</h2>
      {account && (
        <div className="auth-identity-row">
          <p>
            Signed in as{' '}
            <strong>{revealIdentity ? account.label : maskIdentity(account.label)}</strong>
          </p>
          <Button
            className="auth-identity-toggle"
            aria-label={revealIdentity ? 'Hide email' : 'Reveal email'}
            aria-pressed={revealIdentity}
            onClick={() => setRevealIdentity((v) => !v)}
          >
            <Eye visible={revealIdentity} />
          </Button>
        </div>
      )}
      {error && !confirmDelete && <p role="alert">{error}</p>}
      {changed && <p role="status">Password changed. Other sessions have been signed out.</p>}
      {changing ? (
        <Form.Root onFormSubmit={save}>
          <PasswordField
            name="current-password"
            value={current}
            onChange={setCurrent}
            disabled={pending}
          />
          <PasswordField name="new-password" value={next} onChange={setNext} disabled={pending} />
          <p>Changing your password signs you out on other devices.</p>
          <Form.Submit className="auth-primary" disabled={!canSave}>
            Save password
          </Form.Submit>
        </Form.Root>
      ) : (
        <>
          {paymentsEnabled && <Payments defaultExpanded={false} />}
          {!desktop && account?.username && (
            <Button
              className="auth-social"
              disabled={pending}
              onClick={() => {
                setError(undefined)
                setChanged(false)
                setChanging(true)
              }}
            >
              Change password
            </Button>
          )}
          {onFeedback && (
            <Button className="auth-social" disabled={pending} onClick={onFeedback}>
              Send feedback
            </Button>
          )}
          <Button className="auth-social" disabled={pending} onClick={leave}>
            Sign out
          </Button>
          <AlertDialog.Root
            open={confirmDelete}
            onOpenChange={(next) => {
              if (!pending) {
                setConfirmDelete(next)
                if (!next) setError(undefined)
              }
            }}
          >
            <Button
              className="auth-link"
              disabled={pending}
              onClick={() => {
                setError(undefined)
                setConfirmDelete(true)
              }}
              style={{ color: 'light-dark(#b91c2e, #ff6b7a)', fontSize: 13 }}
            >
              Delete account
            </Button>
            <AlertDialog.Viewport className="auth-alert-viewport">
              <AlertDialog.Backdrop forceRender className="auth-alert-backdrop" />
              <AlertDialog.Popup className="auth-alert-popup">
                <AlertDialog.Title
                  style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.25, textAlign: 'left' }}
                >
                  Delete account?
                </AlertDialog.Title>
                <AlertDialog.Description
                  style={{ margin: 0, fontSize: 14, lineHeight: 1.5, opacity: 0.8 }}
                >
                  Permanently delete your account, app records, and chat history? Active store
                  subscriptions should be canceled in your store settings.
                </AlertDialog.Description>
                {error ? (
                  <p role="alert" style={{ margin: 0, fontSize: 13 }}>
                    {error}
                  </p>
                ) : null}
                <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                  <AlertDialog.Close
                    cancel
                    className="auth-social"
                    disabled={pending}
                    style={{ flex: 1, marginTop: 0, borderRadius: 12 }}
                  >
                    Cancel
                  </AlertDialog.Close>
                  <Button
                    className="auth-primary"
                    disabled={pending}
                    onClick={() => void removeAccount()}
                    style={{
                      flex: 1,
                      marginTop: 0,
                      borderRadius: 12,
                      backgroundColor: 'light-dark(#b91c2e, #ff6b7a)',
                      color: 'light-dark(#ffffff, #190709)',
                    }}
                  >
                    {pending ? 'Deleting…' : 'Delete'}
                  </Button>
                </div>
              </AlertDialog.Popup>
            </AlertDialog.Viewport>
          </AlertDialog.Root>
        </>
      )}
    </div>
  )
}
