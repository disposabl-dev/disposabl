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
import { useAccount, type ProvidersConfig } from '@disposabl/kit/client/auth/hooks'
import { AuthAlert, AuthStatus } from '@disposabl/kit/client/auth/ui/AccountActions'
import { DesktopSignInPanel as KitDesktopSignInPanel } from '@disposabl/kit/client/auth/ui/AuthForm'
import {
  Avatar,
  AvatarFallback,
  Button,
  buttonVariants,
  Field,
  FieldLabel,
  Form,
  FormSubmit,
  Input,
  Separator,
  Spinner,
} from '@disposabl/kit/client/ui'
import { useQuery } from 'convex/react'
import { useReducedMotion } from 'one'
import { lazy, Suspense, useEffect, useId, useState, type ReactNode } from 'react'
import { api as backendApi } from '../../../../packages/backend/convex/_generated/api'
import { features, project } from '../../lib/features'
import { copyText } from '../../lib/native'
import { PlatformIcon } from '../design/Icons'
import { SessionActions } from './AccountActions'

const LazyPaymentsPanel = lazy(() => import('../payments/PaymentsPanel'))
const H2 = 'm-0 text-lg font-semibold tracking-tight text-foreground'

const AUTH_ERRORS: Record<string, string> = {
  INVALID_EMAIL: 'Enter a valid email address.',
  EMAIL_TAKEN: 'An account with that email already exists. Try signing in instead.',
  EMAIL_NOT_FOUND: 'No account found with that email address.',
  USER_NOT_FOUND: 'No account found with that email address.',
  INVALID_CHALLENGE: 'This link has expired or was already used. Request a new one.',
  INCORRECT_CODE:
    'This verification code is invalid or out of date. Open the newest email we sent.',
  MISSING_SECRET: 'Open this link in the same browser or app where you started.',
  WRONG_USER: 'Sign in to the account that started this request and open the link again.',
  PASSWORD_HAS_SURROUNDING_WHITESPACE: 'Remove spaces at the start or end of the password.',
  PASSWORD_TOO_COMMON: 'This password is too common. Choose a less predictable one.',
  NOT_LOGGED_IN: 'Your session has ended. Sign in again.',
  INVALID_CREDENTIALS: 'Incorrect current password.',
  OTHER_ERROR: 'Something went wrong. Please try again.',
}

type AuthUserError = {
  error: string
  retryAfterMs?: number
  minimumLength?: number
  maximumLength?: number
}

export function authErrorMessage(e: AuthUserError): string {
  if (e.error === 'PASSWORD_TOO_SHORT')
    return `Use at least ${e.minimumLength ?? DEFAULT_MIN_PASSWORD_LENGTH} characters.`
  if (e.error === 'PASSWORD_TOO_LONG') return `Use at most ${e.maximumLength ?? 128} characters.`
  if (e.error === 'RATE_LIMITED')
    return `Too many attempts. Try again in ${Math.ceil((e.retryAfterMs ?? 1000) / 1000)} seconds.`
  return AUTH_ERRORS[e.error] ?? 'Check your email and password and try again.'
}

export const GoogleIcon = () => (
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

export const AppleIcon = () => <PlatformIcon platform="ios" size={16} />

const EyeIcon = ({ visible }: { visible: boolean }) => (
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

const OutlineBtn = (p: { disabled?: boolean; onClick: () => void; children: ReactNode }) => (
  <Button variant="outline" size="lg" className="w-full" {...p} />
)

const LinkBtn = ({
  disabled,
  onClick,
  choice,
  children,
}: {
  disabled?: boolean
  onClick: () => void
  choice?: string
  children: ReactNode
}) => (
  <div className="flex justify-center">
    <Button variant="link" size="sm" data-choice={choice} disabled={disabled} onClick={onClick}>
      {children}
    </Button>
  </div>
)

function SubmitBtn({
  ready,
  pending,
  busyLabel,
  className = 'relative w-full',
  children,
}: {
  ready: boolean
  pending: boolean
  busyLabel: string
  className?: string
  children: ReactNode
}) {
  const reduced = useReducedMotion()
  return (
    <FormSubmit size="lg" className={className} disabled={!ready} aria-busy={pending}>
      <span>{children}</span>
      {pending && !reduced && (
        <span className="absolute right-3.5">
          <Spinner className="text-current" aria-label={busyLabel} />
        </span>
      )}
    </FormSubmit>
  )
}

function maskIdentity(v: string) {
  const s = v.trim()
  const at = s.indexOf('@')
  return at > 1 ? `${s[0]}••••${s.slice(at)}` : s.length > 3 ? `${s.slice(0, 2)}••••` : '••••'
}

function PasswordField(p: {
  name: 'password' | 'current-password' | 'new-password'
  value: string
  onChange: (v: string) => void
  disabled: boolean
  signup?: boolean
  onForgot?: () => void
}) {
  const [visible, setVisible] = useState(false)
  const hintId = useId()
  const label =
    p.name === 'password'
      ? 'Password'
      : p.name === 'new-password'
        ? 'New password'
        : 'Current password'
  const isNew = p.signup || p.name === 'new-password'

  return (
    <Field name={p.name}>
      <div className="flex items-center justify-between gap-2">
        <FieldLabel>{label}</FieldLabel>
        {p.onForgot && !isNew ? (
          <Button
            variant="link"
            size="sm"
            className="min-h-11 px-1 text-xs font-normal text-muted-foreground hover:text-foreground sm:h-auto sm:min-h-0 sm:px-0 sm:py-0"
            disabled={p.disabled}
            onClick={p.onForgot}
          >
            Forgot password?
          </Button>
        ) : p.name !== 'current-password' && isNew ? (
          <span id={hintId} className="text-xs text-muted-foreground">
            At least {DEFAULT_MIN_PASSWORD_LENGTH} characters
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
          disabled={p.disabled}
          value={p.value}
          onValueChange={p.onChange}
        />
        <Button
          variant="ghost"
          size="icon"
          className="absolute right-0 text-muted-foreground hover:bg-transparent hover:text-foreground sm:right-0.5"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          disabled={p.disabled}
          onClick={() => setVisible((v) => !v)}
        >
          <EyeIcon visible={visible} />
        </Button>
      </div>
    </Field>
  )
}

function useAuthAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  async function run(action: () => Promise<string | void>, fallback: string): Promise<boolean> {
    setError(undefined)
    setPending(true)
    try {
      const failure = await action()
      if (failure) {
        setError(failure)
        return false
      }
      return true
    } catch {
      setError(fallback)
      return false
    } finally {
      setPending(false)
    }
  }
  return { pending, error, setError, run }
}

export function CredentialsForm(p: {
  mode: Mode
  onMode: (mode: Mode) => void
  onSubmit?: (email: string, password: string) => Promise<string | undefined>
  onRequestReset?: (email: string) => Promise<string | undefined>
  social?: Social
  waiting?: boolean
  unavailable?: string
  footer?: ReactNode
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { pending, error, setError, run: runTask } = useAuthAction()

  const isSignUp = p.mode === 'sign-up'
  const isForgot = p.mode === 'forgot-password'
  const inputsDisabled = !(isForgot ? p.onRequestReset : p.onSubmit) || pending || !!p.unavailable
  const actionsDisabled = inputsDisabled || !!p.waiting
  const trimmedEmail = email.trim()
  const ready =
    !actionsDisabled &&
    trimmedEmail.includes('@') &&
    trimmedEmail.includes('.') &&
    (isForgot || [...password].length >= (isSignUp ? DEFAULT_MIN_PASSWORD_LENGTH : 1))
  const alert = error || p.unavailable || (!isForgot ? p.social?.error : undefined)
  const run = (action: () => Promise<string | void>) =>
    !actionsDisabled &&
    void runTask(
      action,
      isForgot
        ? 'Couldn’t send reset email. Please try again.'
        : 'Couldn’t sign in. Please try again.',
    )

  const switchMode = (next: Mode) => {
    setPassword('')
    setError(undefined)
    p.onMode(next)
  }

  return (
    <div className="flex flex-col gap-4">
      {isForgot && (
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Enter your email address and we’ll send you a reset link.
        </p>
      )}
      {!isForgot && (p.social?.google || p.social?.apple) && (
        <div className="flex flex-col gap-2.5">
          {p.social.google && (
            <OutlineBtn
              disabled={actionsDisabled}
              onClick={() => void run(() => p.social!.signIn('google'))}
            >
              <GoogleIcon />
              Continue with Google
            </OutlineBtn>
          )}
          {p.social.apple && (
            <OutlineBtn
              disabled={actionsDisabled}
              onClick={() => void run(() => p.social!.signIn('apple'))}
            >
              <AppleIcon />
              Continue with Apple
            </OutlineBtn>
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
          if (isForgot && p.onRequestReset) void run(() => p.onRequestReset!(trimmedEmail))
          else if (p.onSubmit) void run(() => p.onSubmit!(trimmedEmail, password))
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
          <PasswordField
            key={p.mode}
            name="password"
            value={password}
            onChange={setPassword}
            signup={isSignUp}
            disabled={inputsDisabled}
            onForgot={
              !isSignUp && p.onRequestReset ? () => switchMode('forgot-password') : undefined
            }
          />
        )}
        {alert && <AuthAlert>{alert}</AuthAlert>}
        <SubmitBtn
          ready={ready}
          pending={pending}
          className="relative mt-1 w-full"
          busyLabel={isForgot ? 'Sending reset link' : isSignUp ? 'Creating account' : 'Signing in'}
        >
          {isForgot ? 'Send reset link' : isSignUp ? 'Create account' : 'Continue'}
        </SubmitBtn>
      </Form>
      <LinkBtn
        choice={isForgot || isSignUp ? 'sign-in' : 'sign-up'}
        disabled={pending}
        onClick={() => switchMode(isForgot || isSignUp ? 'sign-in' : 'sign-up')}
      >
        {isForgot || isSignUp ? 'Already have an account? Sign in' : 'New here? Create an account'}
      </LinkBtn>
      {!isForgot && p.footer}
    </div>
  )
}

function MobileHandoffCard(p: {
  flow: EmailFlowKind
  emailCode: string
  onFallback: () => void
  fallbackLabel: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex flex-col gap-3 text-center">
      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
        Started in the {project.name} mobile app? Tap below to continue in the app, or copy the code
        and paste it there.
      </p>
      <a
        href={mobileAuthDeepLink(p.flow, p.emailCode, project.scheme)}
        className={buttonVariants({ size: 'lg', className: 'w-full' })}
      >
        Open in {project.name}
      </a>
      <OutlineBtn
        onClick={() =>
          void copyText(p.emailCode).then(
            (success) => setCopied(success),
            () => setCopied(false),
          )
        }
      >
        {copied ? 'Code copied' : 'Copy verification code'}
      </OutlineBtn>
      <LinkBtn onClick={p.onFallback}>{p.fallbackLabel}</LinkBtn>
    </div>
  )
}

function CheckEmailView(p: {
  kind: 'sign-up' | 'recovery'
  email: string
  isNative?: boolean
  onResend: () => Promise<string | undefined>
  onCode?: (code: string) => void
  onBack: () => void
}) {
  const [rawCode, setRawCode] = useState('')
  const [resent, setResent] = useState(false)
  const { pending, error, run } = useAuthAction()
  const parsedCode = extractEmailCode(rawCode)

  async function resend() {
    if (pending) return
    setResent(false)
    if (await run(p.onResend, 'Couldn’t resend the email. Please try again.')) setResent(true)
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5 text-center">
        <h2 className={H2}>Check your email</h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          We sent a {p.kind === 'sign-up' ? 'verification' : 'password reset'} link to{' '}
          <strong className="text-foreground">{p.email}</strong>.{' '}
          {p.kind === 'sign-up'
            ? 'Open it to finish creating your account.'
            : 'Open it within 10 minutes to choose a new password.'}
        </p>
      </div>
      {p.isNative && p.onCode && (
        <Form className="gap-3" onFormSubmit={() => parsedCode && p.onCode!(parsedCode)}>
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
            {p.kind === 'sign-up' ? 'Verify email' : 'Continue to reset password'}
          </FormSubmit>
        </Form>
      )}
      {error && <AuthAlert>{error}</AuthAlert>}
      {resent && <AuthStatus>Email sent again to {p.email}.</AuthStatus>}
      <OutlineBtn disabled={pending} onClick={() => void resend()}>
        {pending ? 'Sending…' : 'Resend email'}
      </OutlineBtn>
      <LinkBtn disabled={pending} onClick={p.onBack}>
        Back to sign in
      </LinkBtn>
    </div>
  )
}

// Format: loadTitle|loadAria|loadText|doneTitle|doneText|handoffVerb|handoffFallback|errTitle|errAction
const FLOW_COPY: Record<EmailFlowKind, string> = {
  'validate-email':
    'Verifying your email|Verifying email|Finishing account setup…|Email verified|Your account is ready. Signing you in…|Finish|Sign in in this browser|Couldn’t verify email|Back to sign in',
  'reset-password':
    'Checking reset link|Checking reset link|Validating your link…|Password updated|Your password has been reset. Signing you in…|Reset|Request a new link in this browser|Reset link unavailable|Request a new reset link',
  'confirm-email-change':
    'Updating your email|Updating email|Confirming your new address…|Email updated|Your primary email address has been changed.|Confirm|Return to account|Couldn’t update email|Back',
}

type CodeFlowState =
  { status: 'loading' } | { status: 'complete' } | { status: 'error'; userError: AuthUserError }

function EmailCodeStatus(p: {
  flow: EmailFlowKind
  state: CodeFlowState
  emailCode: string
  isNative?: boolean
  onComplete?: () => void
  onPrimaryError: () => void
  onSecondaryError?: () => void
  onDone?: () => void
}) {
  const { state } = p
  useEffect(() => {
    if (state.status === 'complete') p.onComplete?.()
  }, [state.status, p.onComplete])

  const c = FLOW_COPY[p.flow].split('|')
  if (state.status === 'loading') {
    return (
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        <h2 className={H2}>{c[0]}</h2>
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          role="status"
          aria-busy="true"
        >
          <Spinner aria-label={c[1]} />
          <span>{c[2]}</span>
        </div>
      </div>
    )
  }
  if (state.status === 'complete') {
    return (
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <h2 className={H2}>{c[3]}</h2>
        <p role="status" className="m-0 text-sm text-muted-foreground">
          {c[4]}
        </p>
        {p.onDone && (
          <Button size="lg" className="mt-1 w-full" onClick={p.onDone}>
            Done
          </Button>
        )}
      </div>
    )
  }
  if (!p.isNative && state.userError.error === 'MISSING_SECRET' && p.emailCode) {
    return (
      <div className="flex flex-col gap-3">
        <h2 className={`${H2} text-center`}>
          {c[5]} in {project.name}
        </h2>
        <MobileHandoffCard
          flow={p.flow}
          emailCode={p.emailCode}
          onFallback={p.onPrimaryError}
          fallbackLabel={c[6]!}
        />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4 text-center">
      <h2 className={H2}>{c[7]}</h2>
      <AuthAlert>{authErrorMessage(state.userError)}</AuthAlert>
      <Button size="lg" className="w-full" onClick={p.onPrimaryError}>
        {c[8]}
      </Button>
      {p.onSecondaryError && <LinkBtn onClick={p.onSecondaryError}>Back to sign in</LinkBtn>}
    </div>
  )
}

type EmailFlowProps = {
  flow: EmailFlowKind
  api: EmailAuthApi
  emailCode: string
  isNative?: boolean
  onComplete?: () => void
  onRequestNewLink?: () => void
  onBack: () => void
}

function ValidateEmailFlow(p: EmailFlowProps) {
  return (
    <EmailCodeStatus
      {...p}
      flow="validate-email"
      state={useCompleteSignUpWithEmailPassword(p.api, { emailCode: p.emailCode })}
      onPrimaryError={p.onBack}
    />
  )
}

function ConfirmEmailChangeFlow(p: EmailFlowProps) {
  return (
    <EmailCodeStatus
      {...p}
      flow="confirm-email-change"
      state={useCompleteChangeEmail(p.api, { emailCode: p.emailCode })}
      onPrimaryError={p.onBack}
      onDone={p.onBack}
    />
  )
}

function ResetPasswordFlow(p: EmailFlowProps) {
  const state = useCompletePasswordRecovery(p.api, { emailCode: p.emailCode })
  const [newPassword, setNewPassword] = useState('')
  const [error, setError] = useState<string>()

  if (state.status !== 'ready') {
    return (
      <EmailCodeStatus
        {...p}
        flow="reset-password"
        state={state}
        onPrimaryError={p.onRequestNewLink ?? p.onBack}
        onSecondaryError={p.onBack}
      />
    )
  }
  const ready = !state.pending && [...newPassword].length >= DEFAULT_MIN_PASSWORD_LENGTH
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <h2 className={H2}>Choose a new password</h2>
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Resetting your password signs you out on other devices.
        </p>
      </div>
      <Form
        className="gap-3.5"
        onFormSubmit={async () => {
          if (!ready) return
          setError(undefined)
          const res = await state.completePasswordRecovery({ newPassword })
          if (res.status === 'error') setError(authErrorMessage(res.userError))
        }}
      >
        <PasswordField
          name="new-password"
          value={newPassword}
          onChange={setNewPassword}
          disabled={state.pending}
        />
        {error && <AuthAlert>{error}</AuthAlert>}
        <SubmitBtn ready={ready} pending={state.pending} busyLabel="Resetting password">
          Reset password
        </SubmitBtn>
      </Form>
    </div>
  )
}

export function EmailFlowView(props: EmailFlowProps) {
  if (props.flow === 'validate-email') return <ValidateEmailFlow {...props} />
  if (props.flow === 'reset-password') return <ResetPasswordFlow {...props} />
  return <ConfirmEmailChangeFlow {...props} />
}

export function ConnectedAuthForm(p: {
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
  const { signIn } = useSignInWithEmailPassword(p.api)
  const { signUp } = useSignUpWithEmailPassword(p.api)
  const { startPasswordRecovery } = useStartPasswordRecovery(p.api)
  const [pendingEmail, setPendingEmail] = useState<{
    kind: 'sign-up' | 'recovery'
    email: string
    password?: string
  } | null>(null)
  const [activeCode, setActiveCode] = useState<{ flow: EmailFlowKind; code: string } | null>(null)

  const currentFlow = activeCode ?? p.initialFlow ?? null
  const clearCode = () => {
    setPendingEmail(null)
    setActiveCode(null)
    p.onClearInitialFlow?.()
  }
  const clearFlows = (nextMode: Mode = 'sign-in') => {
    clearCode()
    p.onMode(nextMode)
  }

  if (currentFlow) {
    return (
      <EmailFlowView
        flow={currentFlow.flow}
        api={p.api}
        emailCode={currentFlow.code}
        isNative={p.isNative}
        onComplete={clearCode}
        onRequestNewLink={() => clearFlows('forgot-password')}
        onBack={() => clearFlows('sign-in')}
      />
    )
  }
  if (pendingEmail) {
    return (
      <CheckEmailView
        kind={pendingEmail.kind}
        email={pendingEmail.email}
        isNative={p.isNative}
        onResend={async () => {
          const res =
            pendingEmail.kind === 'sign-up'
              ? await signUp({ email: pendingEmail.email, password: pendingEmail.password ?? '' })
              : await startPasswordRecovery({ email: pendingEmail.email })
          return res.success ? undefined : authErrorMessage(res.userError)
        }}
        onCode={
          p.isNative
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
      {...p}
      onSubmit={async (email, password) => {
        if (p.mode === 'sign-up') {
          const res = await signUp({ email, password })
          if (!res.success) return authErrorMessage(res.userError)
          setPendingEmail({ kind: 'sign-up', email, password })
          return undefined
        }
        const res = await signIn({ email, password })
        return res.status === 'error' ? authErrorMessage(res.userError) : undefined
      }}
      onRequestReset={async (email) => {
        const res = await startPasswordRecovery({ email })
        if (!res.success) return authErrorMessage(res.userError)
        setPendingEmail({ kind: 'recovery', email: res.sentTo })
        return undefined
      }}
    />
  )
}

export function AccountPanel(p: {
  api: EmailAuthApi
  desktop?: boolean
  onFeedback?: () => void
  onSignedOut?: () => void
}) {
  const emailAccount = useQuery(p.api.account)
  const s = useAccount(p.api as unknown as AuthApi, {
    deleteAccount: backendApi.users.deleteAccount,
  })
  const [reveal, setReveal] = useState(false)
  const label = emailAccount?.label ?? s.account?.label

  return (
    <div className="flex flex-col gap-4">
      {label && (
        <div className="flex items-center gap-3 rounded-xl bg-muted/40 p-3.5">
          <Avatar>
            <AvatarFallback className="bg-primary font-semibold text-primary-foreground">
              {reveal ? label.slice(0, 2).toUpperCase() : '•'}
            </AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-semibold text-foreground">
              {reveal ? label : maskIdentity(label)}
            </span>
            <span className="text-xs text-muted-foreground">Signed in</span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 text-muted-foreground hover:text-foreground sm:h-9 sm:w-9"
            aria-label={reveal ? 'Hide email' : 'Reveal email'}
            aria-pressed={reveal}
            onClick={() => setReveal((v) => !v)}
          >
            <EyeIcon visible={reveal} />
          </Button>
        </div>
      )}
      {s.error && !s.confirmingDelete && <AuthAlert>{s.error}</AuthAlert>}
      {s.changed && <AuthStatus>Password changed. Other sessions have been signed out.</AuthStatus>}
      {features.paymentsEnabled && !s.changingPassword && !s.confirmingDelete && (
        <Suspense fallback={null}>
          <LazyPaymentsPanel defaultExpanded={false} />
        </Suspense>
      )}
      {s.changingPassword ? (
        <Form className="gap-3.5" onFormSubmit={() => void s.savePassword()}>
          <PasswordField
            name="current-password"
            value={s.currentPassword}
            onChange={s.setCurrentPassword}
            disabled={s.pending}
          />
          <PasswordField
            name="new-password"
            value={s.newPassword}
            onChange={s.setNewPassword}
            disabled={s.pending}
          />
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
            Changing your password signs you out on other devices.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1"
              disabled={s.pending}
              onClick={s.cancelPasswordChange}
            >
              Cancel
            </Button>
            <FormSubmit className="flex-1" disabled={!s.canSavePassword}>
              Save password
            </FormSubmit>
          </div>
        </Form>
      ) : (
        <SessionActions state={s} onSignedOut={p.onSignedOut}>
          {!p.desktop && emailAccount?.hasPassword && (
            <OutlineBtn disabled={s.pending} onClick={s.startPasswordChange}>
              Change password
            </OutlineBtn>
          )}
          {p.onFeedback && (
            <OutlineBtn disabled={s.pending} onClick={p.onFeedback}>
              Send feedback
            </OutlineBtn>
          )}
        </SessionActions>
      )}
    </div>
  )
}

export const DesktopSignInPanel = ({
  api,
  ...rest
}: {
  api: EmailAuthApi
  loading: boolean
  config?: ProvidersConfig
}) => <KitDesktopSignInPanel api={api as unknown as AuthApi} {...rest} />
