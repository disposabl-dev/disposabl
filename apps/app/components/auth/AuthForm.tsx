import { DEFAULT_MIN_PASSWORD_LENGTH } from '@convex-dev/auth/methods/email-password'
import {
  useCompleteChangeEmail,
  useCompletePasswordRecovery,
  useCompleteSignUpWithEmailPassword,
  useSignInWithEmailPassword,
  useSignUpWithEmailPassword,
  useStartPasswordRecovery,
} from '@convex-dev/auth/methods/email-password/react'
import {
  extractEmailCode,
  mobileAuthDeepLink,
  type AuthApi,
  type EmailAuthApi,
  type EmailFlowKind,
  type Mode,
  type Social,
} from '@disposabl/kit/client/auth'
import {
  useAccount,
  useDesktopSignIn,
  type ProvidersConfig,
} from '@disposabl/kit/client/auth/hooks'
import { useQuery } from 'convex/react'
import { One, useReducedMotion } from 'one'
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { features, project } from '../../lib/features'
import { Avatar, AvatarFallback } from '../ui/avatar'
import { Button, buttonVariants } from '../ui/button'
import { Field, FieldLabel, Form, FormSubmit } from '../ui/field'
import { Input } from '../ui/input'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'
import { SessionActions } from './AccountActions'

const LazyPaymentsPanel = lazy(() => import('../payments/PaymentsPanel'))

export function authErrorMessage(error: {
  error: string
  retryAfterMs?: number
  minimumLength?: number
  maximumLength?: number
}): string {
  switch (error.error) {
    case 'INVALID_EMAIL':
      return 'Enter a valid email address.'
    case 'EMAIL_TAKEN':
      return 'An account with that email already exists. Try signing in instead.'
    case 'EMAIL_NOT_FOUND':
    case 'USER_NOT_FOUND':
      return 'No account found with that email address.'
    case 'INVALID_CHALLENGE':
      return 'This link has expired or was already used. Request a new one.'
    case 'INCORRECT_CODE':
      return 'This verification code is invalid or out of date. Open the newest email we sent.'
    case 'MISSING_SECRET':
      return 'Open this link in the same browser or app where you started.'
    case 'WRONG_USER':
      return 'Sign in to the account that started this request and open the link again.'
    case 'PASSWORD_TOO_SHORT':
      return `Use at least ${error.minimumLength ?? DEFAULT_MIN_PASSWORD_LENGTH} characters.`
    case 'PASSWORD_TOO_LONG':
      return `Use at most ${error.maximumLength ?? 128} characters.`
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return 'Remove spaces at the start or end of the password.'
    case 'PASSWORD_TOO_COMMON':
      return 'This password is too common. Choose a less predictable one.'
    case 'RATE_LIMITED':
      return `Too many attempts. Try again in ${Math.ceil((error.retryAfterMs ?? 1000) / 1000)} seconds.`
    case 'NOT_LOGGED_IN':
      return 'Your session has ended. Sign in again.'
    case 'INVALID_CREDENTIALS':
      return 'Incorrect current password.'
    case 'OTHER_ERROR':
      return 'Something went wrong. Please try again.'
    default:
      return 'Check your email and password and try again.'
  }
}

export function GoogleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09a7.12 7.12 0 0 1 0-4.18V7.07H2.18A11.98 11.98 0 0 0 1 12c0 1.94.46 3.77 1.18 4.93l3.66-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53Z"
      />
    </svg>
  )
}

export function AppleIcon() {
  return (
    <svg width="16" height="16" viewBox="18 15 20 21" aria-hidden="true">
      <path
        fill="currentColor"
        d="M28.2226562,20.3846154 C29.0546875,20.3846154 30.0976562,19.8048315 30.71875,19.0317864 C31.28125,18.3312142 31.6914062,17.352829 31.6914062,16.3744437 C31.6914062,16.2415766 31.6796875,16.1087095 31.65625,16 C30.7304687,16.0362365 29.6171875,16.640178 28.9492187,17.4494596 C28.421875,18.06548 27.9414062,19.0317864 27.9414062,20.0222505 C27.9414062,20.1671964 27.9648438,20.3121424 27.9765625,20.3604577 C28.0351562,20.3725366 28.1289062,20.3846154 28.2226562,20.3846154 Z M25.2929688,35 C26.4296875,35 26.9335938,34.214876 28.3515625,34.214876 C29.7929688,34.214876 30.109375,34.9758423 31.375,34.9758423 C32.6171875,34.9758423 33.4492188,33.792117 34.234375,32.6325493 C35.1132812,31.3038779 35.4765625,29.9993643 35.5,29.9389701 C35.4179688,29.9148125 33.0390625,28.9122695 33.0390625,26.0979021 C33.0390625,23.6579784 34.9140625,22.5588048 35.0195312,22.474253 C33.7773438,20.6382708 31.890625,20.5899555 31.375,20.5899555 C29.9804688,20.5899555 28.84375,21.4596313 28.1289062,21.4596313 C27.3554688,21.4596313 26.3359375,20.6382708 25.1289062,20.6382708 C22.8320312,20.6382708 20.5,22.5950413 20.5,26.2911634 C20.5,28.5861411 21.3671875,31.013986 22.4335938,32.5842339 C23.3476562,33.9129053 24.1445312,35 25.2929688,35 Z"
      />
    </svg>
  )
}

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {visible ? (
        <path d="M3 3l18 18M9.4 5.4A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 4M6 6.8A17 17 0 0 0 2 12s3.5 7 10 7a10 10 0 0 0 5.2-1.5M10 10a3 3 0 0 0 4.2 4.2" />
      ) : (
        <>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  )
}

function maskIdentity(value: string) {
  const trimmed = value.trim()
  const at = trimmed.indexOf('@')
  if (at > 1) return `${trimmed[0]}••••${trimmed.slice(at)}`
  if (trimmed.length > 3) return `${trimmed.slice(0, 2)}••••`
  return '••••'
}

function PasswordInputField({
  name,
  value,
  onChange,
  disabled,
  signup,
  onForgot,
}: {
  name: 'password' | 'current-password' | 'new-password'
  value: string
  onChange: (value: string) => void
  disabled: boolean
  signup?: boolean
  onForgot?: () => void
}) {
  const [visible, setVisible] = useState(false)
  const hintId = useId()
  const label =
    name === 'password' ? 'Password' : name === 'new-password' ? 'New password' : 'Current password'
  const isNew = signup || name === 'new-password'
  const hint = `At least ${DEFAULT_MIN_PASSWORD_LENGTH} characters`

  return (
    <Field name={name}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel>{label}</FieldLabel>
        {onForgot && !isNew ? (
          <Button
            variant="link"
            size="sm"
            className="min-h-11 px-1 text-xs font-normal text-muted-foreground hover:text-foreground sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
            disabled={disabled}
            onClick={onForgot}
          >
            Forgot password?
          </Button>
        ) : name !== 'current-password' && isNew ? (
          <span id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </div>
      <div className="relative flex items-center">
        <Input
          type={visible ? 'text' : 'password'}
          className="min-h-11 pr-11"
          aria-describedby={isNew ? hintId : undefined}
          autoComplete={isNew ? 'new-password' : 'current-password'}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={label}
          required
          disabled={disabled}
          value={value}
          onValueChange={onChange}
        />
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-0 text-muted-foreground hover:bg-transparent hover:text-foreground sm:right-0.5"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          disabled={disabled}
          onClick={() => setVisible((prev) => !prev)}
        >
          <EyeIcon visible={visible} />
        </Button>
      </div>
    </Field>
  )
}

export function CredentialsForm({
  mode,
  onMode,
  onSubmit,
  onRequestReset,
  social,
  waiting,
  unavailable,
  footer,
}: {
  mode: Mode
  onMode: (mode: Mode) => void
  onSubmit?: (email: string, password: string) => Promise<string | undefined>
  onRequestReset?: (email: string) => Promise<string | undefined>
  social?: Social
  waiting?: boolean
  unavailable?: string
  footer?: ReactNode
}) {
  const reduced = useReducedMotion()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  const isSignUp = mode === 'sign-up'
  const isForgot = mode === 'forgot-password'
  const activeHandler = isForgot ? onRequestReset : onSubmit
  const inputsDisabled = !activeHandler || pending || !!unavailable
  const actionsDisabled = inputsDisabled || !!waiting
  const trimmedEmail = email.trim()
  const emailLooksValid = trimmedEmail.includes('@') && trimmedEmail.includes('.')
  const ready = isForgot
    ? !actionsDisabled && emailLooksValid
    : !actionsDisabled &&
      emailLooksValid &&
      [...password].length >= (isSignUp ? DEFAULT_MIN_PASSWORD_LENGTH : 1)
  const hasSocial = !isForgot && !!(social?.google || social?.apple)
  const alert = error || unavailable || (!isForgot ? social?.error : undefined)

  async function runAction(action: () => Promise<string | void>) {
    if (actionsDisabled) return
    setError(undefined)
    setPending(true)
    try {
      const failure = await action()
      if (failure) setError(failure)
    } catch {
      setError(
        isForgot
          ? 'Couldn’t send reset email. Please try again.'
          : 'Couldn’t sign in. Please try again.',
      )
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {isForgot && (
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Enter your email address and we’ll send you a reset link.
        </p>
      )}

      {hasSocial && (
        <div className="flex flex-col gap-2.5">
          {social.google && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={actionsDisabled}
              onClick={() => void runAction(() => social.signIn('google'))}
            >
              <GoogleIcon />
              Continue with Google
            </Button>
          )}
          {social.apple && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={actionsDisabled}
              onClick={() => void runAction(() => social.signIn('apple'))}
            >
              <AppleIcon />
              Continue with Apple
            </Button>
          )}
          <div className="my-1 flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" />
            <span>or</span>
            <Separator className="flex-1" />
          </div>
        </div>
      )}

      <Form
        className="gap-3.5"
        onFormSubmit={() => {
          if (!ready) return
          if (isForgot && onRequestReset) void runAction(() => onRequestReset(trimmedEmail))
          else if (onSubmit) void runAction(() => onSubmit(trimmedEmail, password))
        }}
      >
        <Field name="email">
          <FieldLabel>Email</FieldLabel>
          <Input
            type="email"
            className="min-h-11"
            placeholder="you@example.com"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            disabled={inputsDisabled}
            value={email}
            onValueChange={setEmail}
          />
        </Field>
        {!isForgot && (
          <PasswordInputField
            key={mode}
            name="password"
            value={password}
            onChange={setPassword}
            signup={isSignUp}
            disabled={inputsDisabled}
            onForgot={
              !isSignUp && onRequestReset
                ? () => {
                    setPassword('')
                    setError(undefined)
                    onMode('forgot-password')
                  }
                : undefined
            }
          />
        )}
        {alert && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
          >
            {alert}
          </p>
        )}
        <FormSubmit
          size="lg"
          className="relative mt-1 w-full"
          disabled={!ready}
          aria-busy={pending}
        >
          <span>{isForgot ? 'Send reset link' : isSignUp ? 'Create account' : 'Continue'}</span>
          {pending && !reduced && (
            <span className="absolute right-3.5">
              <Spinner
                className="text-current"
                aria-label={
                  isForgot ? 'Sending reset link' : isSignUp ? 'Creating account' : 'Signing in'
                }
              />
            </span>
          )}
        </FormSubmit>
      </Form>

      <div className="flex items-center justify-center">
        <Button
          variant="link"
          size="sm"
          data-choice={isForgot || isSignUp ? 'sign-in' : 'sign-up'}
          disabled={pending}
          onClick={() => {
            setPassword('')
            setError(undefined)
            onMode(isForgot || isSignUp ? 'sign-in' : 'sign-up')
          }}
        >
          {isForgot || isSignUp
            ? 'Already have an account? Sign in'
            : 'New here? Create an account'}
        </Button>
      </div>

      {!isForgot && footer}
    </div>
  )
}

function MobileHandoffCard({
  flow,
  emailCode,
  onFallback,
  fallbackLabel,
}: {
  flow: EmailFlowKind
  emailCode: string
  onFallback: () => void
  fallbackLabel: string
}) {
  const [copied, setCopied] = useState(false)
  const deepLink = mobileAuthDeepLink(flow, emailCode, project.scheme)

  async function copyCode() {
    try {
      const nav =
        typeof navigator !== 'undefined'
          ? (navigator as { clipboard?: { writeText?: (text: string) => Promise<void> } })
          : undefined
      if (nav?.clipboard?.writeText) {
        await nav.clipboard.writeText(emailCode)
      } else if (One.Clipboard?.setString) {
        await One.Clipboard.setString(emailCode)
      }
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 text-center">
      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
        Started in the {project.name} mobile app? Tap below to continue in the app, or copy the code
        and paste it there.
      </p>
      <a href={deepLink} className={buttonVariants({ size: 'lg', className: 'w-full' })}>
        Open in {project.name}
      </a>
      <Button variant="outline" size="lg" className="w-full" onClick={() => void copyCode()}>
        {copied ? 'Code copied' : 'Copy verification code'}
      </Button>
      <div className="flex justify-center">
        <Button variant="link" size="sm" onClick={onFallback}>
          {fallbackLabel}
        </Button>
      </div>
    </div>
  )
}

function CheckEmailView({
  kind,
  email,
  isNative,
  onResend,
  onCode,
  onBack,
}: {
  kind: 'sign-up' | 'recovery'
  email: string
  isNative?: boolean
  onResend: () => Promise<string | undefined>
  onCode?: (code: string) => void
  onBack: () => void
}) {
  const [rawCode, setRawCode] = useState('')
  const [pending, setPending] = useState(false)
  const [resent, setResent] = useState(false)
  const [error, setError] = useState<string>()
  const parsedCode = extractEmailCode(rawCode)

  async function resend() {
    if (pending) return
    setPending(true)
    setError(undefined)
    setResent(false)
    try {
      const failure = await onResend()
      if (failure) setError(failure)
      else setResent(true)
    } catch {
      setError('Couldn’t resend the email. Please try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Check your email
        </h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          {kind === 'sign-up' ? (
            <>
              We sent a verification link to <strong className="text-foreground">{email}</strong>.
              Open it to finish creating your account.
            </>
          ) : (
            <>
              We sent a password reset link to <strong className="text-foreground">{email}</strong>.
              Open it within 10 minutes to choose a new password.
            </>
          )}
        </p>
      </div>

      {isNative && onCode ? (
        <Form
          className="gap-3"
          onFormSubmit={() => {
            if (parsedCode) onCode(parsedCode)
          }}
        >
          <p className="m-0 text-center text-xs leading-relaxed text-muted-foreground">
            Tap “Open in {project.name}” from the link, or paste the verification code or link
            below.
          </p>
          <Field name="email-code">
            <FieldLabel>Verification code</FieldLabel>
            <Input
              className="min-h-11"
              placeholder="Paste code or link"
              autoCapitalize="none"
              spellCheck={false}
              value={rawCode}
              onValueChange={setRawCode}
            />
          </Field>
          <FormSubmit size="lg" className="w-full" disabled={!parsedCode}>
            {kind === 'sign-up' ? 'Verify email' : 'Continue to reset password'}
          </FormSubmit>
        </Form>
      ) : null}

      {error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </p>
      )}
      {resent && (
        <p
          role="status"
          className="m-0 rounded-lg border border-border bg-muted px-3 py-2 text-center text-xs text-foreground"
        >
          Email sent again to {email}.
        </p>
      )}

      <Button
        variant="outline"
        size="lg"
        className="w-full"
        disabled={pending}
        onClick={() => void resend()}
      >
        {pending ? 'Sending…' : 'Resend email'}
      </Button>
      <div className="flex justify-center">
        <Button variant="link" size="sm" disabled={pending} onClick={onBack}>
          Back to sign in
        </Button>
      </div>
    </div>
  )
}

export function ValidateEmailView({
  api,
  emailCode,
  isNative,
  onComplete,
  onBack,
}: {
  api: EmailAuthApi
  emailCode: string
  isNative?: boolean
  onComplete?: () => void
  onBack: () => void
}) {
  const state = useCompleteSignUpWithEmailPassword(api, { emailCode })

  useEffect(() => {
    if (state.status === 'complete') onComplete?.()
  }, [state.status, onComplete])

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Verifying your email
        </h2>
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-busy="true"
        >
          <Spinner aria-label="Verifying email" />
          <span>Finishing account setup…</span>
        </div>
      </div>
    )
  }

  if (state.status === 'complete') {
    return (
      <div className="flex flex-col items-center gap-2 py-2 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">Email verified</h2>
        <p role="status" className="m-0 text-sm text-muted-foreground">
          Your account is ready. Signing you in…
        </p>
      </div>
    )
  }

  if (!isNative && state.userError.error === 'MISSING_SECRET' && emailCode) {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="m-0 text-center text-lg font-semibold tracking-tight text-foreground">
          Finish in {project.name}
        </h2>
        <MobileHandoffCard
          flow="validate-email"
          emailCode={emailCode}
          onFallback={onBack}
          fallbackLabel="Sign in in this browser"
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 text-center">
      <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
        Couldn’t verify email
      </h2>
      <p
        role="alert"
        className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        {authErrorMessage(state.userError)}
      </p>
      <Button size="lg" className="w-full" onClick={onBack}>
        Back to sign in
      </Button>
    </div>
  )
}

export function ResetPasswordView({
  api,
  emailCode,
  isNative,
  onComplete,
  onRequestNewLink,
  onBack,
}: {
  api: EmailAuthApi
  emailCode: string
  isNative?: boolean
  onComplete?: () => void
  onRequestNewLink: () => void
  onBack: () => void
}) {
  const state = useCompletePasswordRecovery(api, { emailCode })
  const [newPassword, setNewPassword] = useState('')
  const [error, setError] = useState<string>()
  const reduced = useReducedMotion()

  useEffect(() => {
    if (state.status === 'complete') onComplete?.()
  }, [state.status, onComplete])

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Checking reset link
        </h2>
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-busy="true"
        >
          <Spinner aria-label="Checking reset link" />
          <span>Validating your link…</span>
        </div>
      </div>
    )
  }

  if (state.status === 'complete') {
    return (
      <div className="flex flex-col items-center gap-2 py-2 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Password updated
        </h2>
        <p role="status" className="m-0 text-sm text-muted-foreground">
          Your password has been reset. Signing you in…
        </p>
      </div>
    )
  }

  if (state.status === 'error') {
    if (!isNative && state.userError.error === 'MISSING_SECRET' && emailCode) {
      return (
        <div className="flex flex-col gap-3">
          <h2 className="m-0 text-center text-lg font-semibold tracking-tight text-foreground">
            Reset in {project.name}
          </h2>
          <MobileHandoffCard
            flow="reset-password"
            emailCode={emailCode}
            onFallback={onRequestNewLink}
            fallbackLabel="Request a new link in this browser"
          />
        </div>
      )
    }

    return (
      <div className="flex flex-col gap-4 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Reset link unavailable
        </h2>
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {authErrorMessage(state.userError)}
        </p>
        <Button size="lg" className="w-full" onClick={onRequestNewLink}>
          Request a new reset link
        </Button>
        <div className="flex justify-center">
          <Button variant="link" size="sm" onClick={onBack}>
            Back to sign in
          </Button>
        </div>
      </div>
    )
  }

  const ready = !state.pending && [...newPassword].length >= DEFAULT_MIN_PASSWORD_LENGTH

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Choose a new password
        </h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Resetting your password signs you out on other devices.
        </p>
      </div>
      <Form
        className="gap-3.5"
        onFormSubmit={async () => {
          if (!ready) return
          setError(undefined)
          const result = await state.completePasswordRecovery({ newPassword })
          if (result.status === 'error') {
            setError(authErrorMessage(result.userError))
          }
        }}
      >
        <PasswordInputField
          name="new-password"
          value={newPassword}
          onChange={setNewPassword}
          disabled={state.pending}
        />
        {error && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}
        <FormSubmit
          size="lg"
          className="relative w-full"
          disabled={!ready}
          aria-busy={state.pending}
        >
          <span>Reset password</span>
          {state.pending && !reduced && (
            <span className="absolute right-3.5">
              <Spinner className="text-current" aria-label="Resetting password" />
            </span>
          )}
        </FormSubmit>
      </Form>
    </div>
  )
}

export function ConfirmEmailChangeView({
  api,
  emailCode,
  isNative,
  onComplete,
  onBack,
}: {
  api: EmailAuthApi
  emailCode: string
  isNative?: boolean
  onComplete?: () => void
  onBack: () => void
}) {
  const state = useCompleteChangeEmail(api, { emailCode })

  useEffect(() => {
    if (state.status === 'complete') onComplete?.()
  }, [state.status, onComplete])

  if (state.status === 'loading') {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
          Updating your email
        </h2>
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-busy="true"
        >
          <Spinner aria-label="Updating email" />
          <span>Confirming your new address…</span>
        </div>
      </div>
    )
  }

  if (state.status === 'complete') {
    return (
      <div className="flex flex-col gap-4 text-center">
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
            Email updated
          </h2>
          <p role="status" className="m-0 text-sm text-muted-foreground">
            Your primary email address has been changed.
          </p>
        </div>
        <Button size="lg" className="w-full" onClick={onBack}>
          Done
        </Button>
      </div>
    )
  }

  if (!isNative && state.userError.error === 'MISSING_SECRET' && emailCode) {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="m-0 text-center text-lg font-semibold tracking-tight text-foreground">
          Confirm in {project.name}
        </h2>
        <MobileHandoffCard
          flow="confirm-email-change"
          emailCode={emailCode}
          onFallback={onBack}
          fallbackLabel="Return to account"
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 text-center">
      <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
        Couldn’t update email
      </h2>
      <p
        role="alert"
        className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
      >
        {authErrorMessage(state.userError)}
      </p>
      <Button size="lg" className="w-full" onClick={onBack}>
        Back
      </Button>
    </div>
  )
}

export function ConnectedAuthForm({
  api,
  mode,
  onMode,
  social,
  waiting,
  unavailable,
  isNative,
  initialFlow,
  onClearInitialFlow,
  footer,
}: {
  api: EmailAuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  social?: Social
  waiting?: boolean
  unavailable?: string
  isNative?: boolean
  initialFlow?: { flow: EmailFlowKind; code: string } | null
  onClearInitialFlow?: () => void
  footer?: ReactNode
}) {
  const { signIn } = useSignInWithEmailPassword(api)
  const { signUp } = useSignUpWithEmailPassword(api)
  const { startPasswordRecovery } = useStartPasswordRecovery(api)

  const [pendingEmail, setPendingEmail] = useState<{
    kind: 'sign-up' | 'recovery'
    email: string
    password?: string
  } | null>(null)
  const [activeCode, setActiveCode] = useState<{ flow: EmailFlowKind; code: string } | null>(null)

  const currentFlow = activeCode ?? initialFlow ?? null

  const clearFlows = (nextMode: Mode = 'sign-in') => {
    setPendingEmail(null)
    setActiveCode(null)
    onClearInitialFlow?.()
    onMode(nextMode)
  }

  if (currentFlow?.flow === 'validate-email') {
    return (
      <ValidateEmailView
        api={api}
        emailCode={currentFlow.code}
        isNative={isNative}
        onComplete={() => {
          setPendingEmail(null)
          setActiveCode(null)
          onClearInitialFlow?.()
        }}
        onBack={() => clearFlows('sign-in')}
      />
    )
  }

  if (currentFlow?.flow === 'reset-password') {
    return (
      <ResetPasswordView
        api={api}
        emailCode={currentFlow.code}
        isNative={isNative}
        onComplete={() => {
          setPendingEmail(null)
          setActiveCode(null)
          onClearInitialFlow?.()
        }}
        onRequestNewLink={() => clearFlows('forgot-password')}
        onBack={() => clearFlows('sign-in')}
      />
    )
  }

  if (currentFlow?.flow === 'confirm-email-change') {
    return (
      <ConfirmEmailChangeView
        api={api}
        emailCode={currentFlow.code}
        isNative={isNative}
        onComplete={() => {
          setActiveCode(null)
          onClearInitialFlow?.()
        }}
        onBack={() => clearFlows('sign-in')}
      />
    )
  }

  if (pendingEmail) {
    return (
      <CheckEmailView
        kind={pendingEmail.kind}
        email={pendingEmail.email}
        isNative={isNative}
        onResend={async () => {
          if (pendingEmail.kind === 'sign-up') {
            const res = await signUp({
              email: pendingEmail.email,
              password: pendingEmail.password ?? '',
            })
            if (!res.success) return authErrorMessage(res.userError)
            return undefined
          }
          const res = await startPasswordRecovery({ email: pendingEmail.email })
          if (!res.success) return authErrorMessage(res.userError)
          return undefined
        }}
        onCode={
          isNative
            ? (code) =>
                setActiveCode({
                  flow: pendingEmail.kind === 'sign-up' ? 'validate-email' : 'reset-password',
                  code,
                })
            : undefined
        }
        onBack={() => clearFlows('sign-in')}
      />
    )
  }

  return (
    <CredentialsForm
      mode={mode}
      onMode={onMode}
      social={social}
      waiting={waiting}
      unavailable={unavailable}
      footer={footer}
      onSubmit={async (email, password) => {
        if (mode === 'sign-up') {
          const result = await signUp({ email, password })
          if (!result.success) return authErrorMessage(result.userError)
          setPendingEmail({ kind: 'sign-up', email, password })
          return undefined
        }
        const result = await signIn({ email, password })
        if (result.status === 'error') return authErrorMessage(result.userError)
        return undefined
      }}
      onRequestReset={async (email) => {
        const result = await startPasswordRecovery({ email })
        if (!result.success) return authErrorMessage(result.userError)
        setPendingEmail({ kind: 'recovery', email: result.sentTo })
        return undefined
      }}
    />
  )
}

export function AccountPanel({
  api,
  desktop = false,
  onFeedback,
  onSignedOut,
}: {
  api: EmailAuthApi
  desktop?: boolean
  onFeedback?: () => void
  onSignedOut?: () => void
}) {
  const emailAccount = useQuery(api.account)
  const state = useAccount(api as unknown as AuthApi, {
    deleteAccount: backendApi.users.deleteAccount,
  })
  const [revealIdentity, setRevealIdentity] = useState(false)
  const label = emailAccount?.label ?? state.account?.label
  const initials = label ? label.slice(0, 2).toUpperCase() : '?'

  return (
    <div className="flex flex-col gap-4">
      {label && (
        <div className="flex items-center gap-3 rounded-xl bg-muted/40 p-3.5">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {revealIdentity ? initials : '•'}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">
              {revealIdentity ? label : maskIdentity(label)}
            </span>
            <span className="text-xs text-muted-foreground">Signed in</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 text-muted-foreground hover:text-foreground sm:h-9 sm:w-9"
            aria-label={revealIdentity ? 'Hide email' : 'Reveal email'}
            aria-pressed={revealIdentity}
            onClick={() => setRevealIdentity((v) => !v)}
          >
            <EyeIcon visible={revealIdentity} />
          </Button>
        </div>
      )}

      {state.error && !state.confirmingDelete && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {state.error}
        </p>
      )}

      {state.changed && (
        <p
          role="status"
          className="m-0 rounded-lg border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-foreground"
        >
          Password changed. Other sessions have been signed out.
        </p>
      )}

      {features.paymentsEnabled && !state.changingPassword && !state.confirmingDelete && (
        <Suspense fallback={null}>
          <LazyPaymentsPanel defaultExpanded={false} />
        </Suspense>
      )}

      {state.changingPassword ? (
        <Form
          className="gap-3.5"
          onFormSubmit={() => {
            void state.savePassword()
          }}
        >
          <PasswordInputField
            name="current-password"
            value={state.currentPassword}
            onChange={state.setCurrentPassword}
            disabled={state.pending}
          />
          <PasswordInputField
            name="new-password"
            value={state.newPassword}
            onChange={state.setNewPassword}
            disabled={state.pending}
          />
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            Changing your password signs you out on other devices.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              disabled={state.pending}
              onClick={state.cancelPasswordChange}
            >
              Cancel
            </Button>
            <FormSubmit className="flex-1" disabled={!state.canSavePassword}>
              Save password
            </FormSubmit>
          </div>
        </Form>
      ) : (
        <SessionActions state={state} onSignedOut={onSignedOut}>
          {!desktop && emailAccount?.hasPassword && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={state.pending}
              onClick={state.startPasswordChange}
            >
              Change password
            </Button>
          )}
          {onFeedback && (
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={state.pending}
              onClick={onFeedback}
            >
              Send feedback
            </Button>
          )}
        </SessionActions>
      )}
    </div>
  )
}

export function DesktopSignInPanel({
  api,
  loading,
  config,
}: {
  api: EmailAuthApi
  loading: boolean
  config?: ProvidersConfig
}) {
  const desktop = useDesktopSignIn({
    api: api as unknown as AuthApi,
    loading,
    config,
  })

  return (
    <div className="flex flex-col gap-4">
      {desktop.request ? (
        <>
          <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
            Enter this code in your browser within five minutes. Only approve a computer you trust.
          </p>
          <div className="rounded-xl bg-muted/60 px-4 py-3.5 text-center font-mono text-2xl font-semibold tracking-[0.26em] text-foreground tabular-nums">
            {desktop.request.code}
          </div>
          <div className="flex flex-col gap-2">
            <Button
              size="lg"
              className="w-full"
              aria-busy={desktop.pending}
              disabled={desktop.pending}
              onClick={() => void desktop.openBrowser(desktop.request!.url)}
            >
              Open browser
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="w-full"
              disabled={desktop.pending}
              onClick={() => void desktop.copyLink()}
            >
              {desktop.copied ? 'Link copied' : 'Copy sign-in link'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
            Continue in your browser here or on another device to sign in securely.
          </p>
          <Button
            size="lg"
            className="w-full"
            disabled={!desktop.canBegin}
            onClick={() => void desktop.begin()}
          >
            Continue in browser
          </Button>
        </>
      )}

      {desktop.error && (
        <p
          role="alert"
          className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
        >
          {desktop.error}
        </p>
      )}
    </div>
  )
}
