import type { AuthApi, EmailAuthApi, Mode } from '@disposabl/kit/client/auth'
import {
  useDesktopApproval,
  usePageParams,
  useWebAuth,
  useWebSocialAuth,
} from '@disposabl/kit/client/auth/web'
import { signupPaths } from '@disposabl/kit/routes'
import { useAction, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { Link, usePathname, useRouter } from 'one'
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { authenticationEnabled, project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { Badge } from '../ui/badge'
import { buttonVariants } from '../ui/button'
import { Card } from '../ui/card'
import { Field, FieldLabel, Form, FormSubmit } from '../ui/field'
import { Spinner } from '../ui/spinner'
import {
  AccountPanel,
  ConfirmEmailChangeView,
  ConnectedAuthForm,
  CredentialsForm,
  ResetPasswordView,
  ValidateEmailView,
} from './AuthForm'

export type GetFileAction = FunctionReference<
  'action',
  'public',
  { fileId: string; appId?: string },
  string
>

const RETURN_TO_STORAGE_KEY = 'disposabl.auth.returnTo.v1'
const RETURN_TO_TTL_MS = 15 * 60 * 1000

export function sanitizeReturnTo(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  if (/^\/connect\?request=[A-Za-z0-9_-]+$/.test(raw)) return raw
  if (/^\/apps\/[A-Za-z0-9_-]+$/.test(raw)) return raw
  return undefined
}

function readStoredReturnTo(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const raw = window.sessionStorage.getItem(RETURN_TO_STORAGE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { path?: unknown; ts?: unknown }
    if (
      typeof parsed?.path !== 'string' ||
      typeof parsed?.ts !== 'number' ||
      Date.now() - parsed.ts > RETURN_TO_TTL_MS
    ) {
      window.sessionStorage.removeItem(RETURN_TO_STORAGE_KEY)
      return undefined
    }
    return sanitizeReturnTo(parsed.path)
  } catch {
    return undefined
  }
}

function writeStoredReturnTo(value: string | undefined) {
  if (typeof window === 'undefined') return
  try {
    if (value) {
      window.sessionStorage.setItem(
        RETURN_TO_STORAGE_KEY,
        JSON.stringify({ path: value, ts: Date.now() }),
      )
    } else {
      window.sessionStorage.removeItem(RETURN_TO_STORAGE_KEY)
    }
  } catch {
    // Ignore storage quota / private browsing errors.
  }
}

const CODE_LENGTH = 8
const cleanDeviceCode = (raw: string) =>
  raw
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase()
    .slice(0, CODE_LENGTH)

function AuthShell({
  title,
  description,
  backHref = '/',
  onBack,
  showLegal = true,
  children,
}: {
  title?: string
  description?: string
  backHref?: string
  onBack?: () => void
  showLegal?: boolean
  children: ReactNode
}) {
  return (
    <main className="ds-desktop-surface flex min-h-dvh flex-col bg-background px-4 py-6 text-foreground">
      <div className="mx-auto flex w-full max-w-4xl items-center">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            ← Back to {project.name}
          </button>
        ) : (
          <Link href={backHref} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            ← Back to {project.name}
          </Link>
        )}
      </div>

      <div className="flex flex-1 flex-col items-center justify-center py-8">
        <Card className="w-full max-w-[400px] gap-5 p-6 shadow-sm sm:p-7">
          <div className="flex flex-col items-center gap-2.5 text-center">
            <DisposablMark size={38} />
            {title && (
              <h1 className="m-0 text-xl font-semibold tracking-tight text-card-foreground">
                {title}
              </h1>
            )}
            {description && (
              <p className="m-0 text-sm leading-relaxed text-muted-foreground">{description}</p>
            )}
          </div>
          {children}
        </Card>

        {showLegal && (
          <p className="mt-5 mb-0 text-center text-xs leading-relaxed text-muted-foreground">
            By continuing, you agree to our{' '}
            <a
              href="/legal/privacy"
              target="_blank"
              rel="noreferrer"
              className="text-foreground underline underline-offset-2"
            >
              Privacy Policy
            </a>{' '}
            and{' '}
            <a
              href="/legal/terms-of-use"
              target="_blank"
              rel="noreferrer"
              className="text-foreground underline underline-offset-2"
            >
              Terms of Use
            </a>
            .
          </p>
        )}
      </div>
    </main>
  )
}

function WebSignInSection({
  api,
  mode,
  onMode,
  waiting,
}: {
  api: EmailAuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  waiting?: boolean
}) {
  const webSocial = useWebSocialAuth(api as unknown as AuthApi)
  return (
    <ConnectedAuthForm
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={waiting || webSocial.waiting}
      unavailable={webSocial.unavailable}
      social={webSocial.social}
    />
  )
}

function DeviceCodeInput({
  value,
  onChange,
  disabled,
  label,
}: {
  value: string[]
  onChange: (next: string[]) => void
  disabled: boolean
  label: string
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([])

  useEffect(() => {
    refs.current[0]?.focus()
  }, [])

  const focusBox = (index: number) => {
    const clamped = Math.max(0, Math.min(CODE_LENGTH - 1, index))
    const input = refs.current[clamped]
    if (input) {
      input.focus()
      input.select()
    }
  }

  const applyChars = (startIndex: number, raw: string) => {
    const cleaned = cleanDeviceCode(raw)
    if (!cleaned) return
    const next = [...value]
    const start = cleaned.length >= CODE_LENGTH ? 0 : startIndex
    for (let i = 0; i < cleaned.length && start + i < CODE_LENGTH; i++) {
      next[start + i] = cleaned[i]!
    }
    onChange(next)
    const nextEmpty = next.findIndex((c, idx) => idx >= start + cleaned.length && !c)
    focusBox(nextEmpty !== -1 ? nextEmpty : Math.min(CODE_LENGTH - 1, start + cleaned.length))
  }

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault()
      const next = [...value]
      if (next[index]) {
        next[index] = ''
        onChange(next)
      } else if (index > 0) {
        next[index - 1] = ''
        onChange(next)
        focusBox(index - 1)
      }
      return
    }
    if (e.key === 'Delete') {
      e.preventDefault()
      const next = [...value]
      next[index] = ''
      onChange(next)
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      focusBox(index - 1)
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      focusBox(index + 1)
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      focusBox(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      focusBox(CODE_LENGTH - 1)
    }
  }

  const handlePaste = (index: number, e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault()
    applyChars(index, e.clipboardData.getData('text'))
  }

  const handleCopy = (e: ClipboardEvent<HTMLInputElement>) => {
    const joined = value.join('')
    if (!joined) return
    e.preventDefault()
    const formatted = joined.length > 4 ? `${joined.slice(0, 4)}-${joined.slice(4)}` : joined
    e.clipboardData.setData('text/plain', formatted)
  }

  return (
    <div className="flex items-center justify-center gap-1.5" role="group" aria-label={label}>
      {value.map((char, index) => (
        <Fragment key={index}>
          {index === 4 && (
            <span className="px-0.5 font-mono text-base text-muted-foreground" aria-hidden="true">
              -
            </span>
          )}
          <input
            ref={(el) => {
              refs.current[index] = el
            }}
            type="text"
            inputMode="text"
            className="h-11 w-9 rounded-lg border border-input bg-card text-center font-mono text-base font-semibold text-foreground uppercase outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
            aria-label={`${label} character ${index + 1} of ${CODE_LENGTH}`}
            value={char}
            disabled={disabled}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const raw = e.currentTarget.value
              if (!raw) {
                const next = [...value]
                next[index] = ''
                onChange(next)
                return
              }
              applyChars(index, raw)
            }}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={(e) => handlePaste(index, e)}
            onCopy={handleCopy}
          />
        </Fragment>
      ))}
    </div>
  )
}

function DesktopApprovalSection({
  api,
  request,
  token,
  isCli,
}: {
  api: EmailAuthApi
  request: string
  token: () => string | null
  isCli: boolean
}) {
  const approval = useDesktopApproval({
    api: api as unknown as AuthApi,
    request,
    token,
  })
  const [chars, setChars] = useState<string[]>(() => Array<string>(CODE_LENGTH).fill(''))
  const [mode, setMode] = useState<Mode>('sign-in')
  const targetLabel = isCli ? 'CLI' : 'desktop'
  const codeLabel = isCli ? 'Code shown in your terminal' : 'Code shown in the desktop app'

  if (approval.loading) {
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Loading desktop sign-in" />
      </div>
    )
  }

  if (approval.expired) {
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        {isCli
          ? 'This sign-in request has ended. Run login again in your terminal.'
          : 'This request has ended. Start again from the desktop app.'}
      </p>
    )
  }

  if (!approval.isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          {isCli
            ? 'Sign in to authorize the CLI. Only continue if you started this request.'
            : 'Sign in for the desktop app. Only continue if you started this request.'}
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {approval.account?.label ? (
          <Badge variant="secondary">{approval.account.label}</Badge>
        ) : null}
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          {isCli ? 'Only approve a terminal you trust.' : 'Only approve a computer you trust.'}
        </p>
      </div>
      <Form
        className="gap-3.5"
        onFormSubmit={() => {
          void approval.submit()
        }}
      >
        <Field name="code">
          <FieldLabel className="text-center">{codeLabel}</FieldLabel>
          <DeviceCodeInput
            value={chars}
            onChange={(next) => {
              setChars(next)
              approval.setCode(next.join(''))
            }}
            disabled={approval.pending}
            label={codeLabel}
          />
        </Field>
        {approval.error && (
          <p
            role="alert"
            className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {approval.error}
          </p>
        )}
        <FormSubmit size="lg" className="w-full" disabled={!approval.ready}>
          {approval.pending ? 'Authorizing…' : `Authorize ${targetLabel}`}
        </FormSubmit>
      </Form>
    </div>
  )
}

function ActiveAccountSection({
  api,
  mode,
  onMode,
  onSignedInChange,
  returnTo,
}: {
  api: EmailAuthApi
  mode: Mode
  onMode: (mode: Mode) => void
  onSignedInChange: (signedIn: boolean) => void
  returnTo?: string
}) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  const showingAccount = !isLoading && isAuthenticated && !returnTo

  useEffect(() => {
    onSignedInChange(showingAccount)
    return () => onSignedInChange(false)
  }, [showingAccount, onSignedInChange])

  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) {
      writeStoredReturnTo(undefined)
      router.replace(returnTo)
    }
  }, [isLoading, isAuthenticated, returnTo, router])

  if (showingAccount) {
    return <AccountPanel api={api} />
  }

  return (
    <WebSignInSection
      api={api}
      mode={mode}
      onMode={onMode}
      waiting={isLoading || isAuthenticated}
    />
  )
}

function DownloadSection({
  api,
  getFile,
  fileId,
  appId,
}: {
  api: EmailAuthApi
  getFile: GetFileAction
  fileId: string
  appId?: string
}) {
  const resolve = useAction(getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [mode, setMode] = useState<Mode>('sign-in')
  const [state, setState] = useState<'loading' | 'ready' | 'auth_required' | 'failed'>('loading')

  useEffect(() => {
    if (isLoading) return
    if (!isAuthenticated && !appId) {
      setState('auth_required')
      return
    }
    let active = true
    setState('loading')
    resolve({ fileId, ...(appId ? { appId } : {}) }).then(
      (url) => {
        if (!active) return
        setState('ready')
        window.location.replace(url)
      },
      (err: unknown) => {
        if (!active) return
        const msg =
          err && typeof err === 'object' && 'data' in err && typeof err.data === 'string'
            ? err.data
            : err instanceof Error
              ? err.message
              : ''
        if (!isAuthenticated && /sign in/i.test(msg)) {
          setState('auth_required')
        } else {
          setState('failed')
        }
      },
    )
    return () => {
      active = false
    }
  }, [appId, fileId, isAuthenticated, isLoading, resolve])

  if (state === 'auth_required' && !isLoading && !isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in to download this build.
        </p>
        <WebSignInSection api={api} mode={mode} onMode={setMode} />
      </div>
    )
  }

  if (state === 'loading') {
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <Spinner aria-label="Preparing download" />
      </div>
    )
  }

  if (state === 'failed') {
    return (
      <p
        role="status"
        className="m-0 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-center text-sm text-destructive"
      >
        Build unavailable. Check your access or try again.
      </p>
    )
  }

  const retryHref = appId
    ? `/download?file=${encodeURIComponent(fileId)}&app=${encodeURIComponent(appId)}`
    : `/download?file=${encodeURIComponent(fileId)}`

  return (
    <p role="status" className="m-0 text-center text-sm text-muted-foreground">
      Download started.{' '}
      <a href={retryHref} className="font-medium text-foreground underline underline-offset-2">
        Try again
      </a>
    </p>
  )
}

export function AuthPage({ returnTo, getFile }: { returnTo?: string; getFile?: GetFileAction }) {
  const path = usePathname()
  const params = usePageParams()
  const router = useRouter()
  const connection = useWebAuth()
  const isDevice = path === '/device'
  const isDownload = path === '/download'
  const isValidateEmail = path === '/validate-email'
  const isResetPassword = path === '/reset-password'
  const isConfirmEmailChange = path === '/confirm-email-change'
  const isEmailFlow = isValidateEmail || isResetPassword || isConfirmEmailChange
  const request = params?.get('request')
  const fileId = params?.get('file')
  const downloadAppId = params?.get('app') ?? undefined
  const emailCode = params?.get('code')?.trim() ?? ''
  const isCli = params?.get('client') === 'cli'
  const isSignupPath = signupPaths.includes(path)
  const modeParam = params?.get('mode')
  const initialMode: Mode =
    modeParam === 'forgot-password'
      ? 'forgot-password'
      : isSignupPath && modeParam !== 'sign-in'
        ? 'sign-up'
        : 'sign-in'
  const [mode, setMode] = useState<Mode>(initialMode)
  const [showingAccount, setShowingAccount] = useState(false)

  const safeReturnTo = sanitizeReturnTo(returnTo)
  const effectiveReturnTo = safeReturnTo ?? readStoredReturnTo()

  useEffect(() => {
    if (safeReturnTo) writeStoredReturnTo(safeReturnTo)
  }, [safeReturnTo])

  const completeReturn = () => {
    const dest = effectiveReturnTo || '/'
    writeStoredReturnTo(undefined)
    router.replace(dest)
  }

  useEffect(() => {
    setMode(initialMode)
  }, [initialMode])

  if (!authenticationEnabled) return null

  const emailApi = connection?.api as unknown as EmailAuthApi | undefined

  if (isDownload) {
    return (
      <AuthShell title="Download build" showLegal={false}>
        {!params ? (
          <div className="flex justify-center py-8" role="status" aria-busy="true">
            <Spinner aria-label="Loading" />
          </div>
        ) : !emailApi || !getFile || !fileId ? (
          <p role="status" className="m-0 text-center text-sm text-muted-foreground">
            Download unavailable.
          </p>
        ) : (
          <DownloadSection
            key={`${fileId}-${downloadAppId ?? ''}`}
            api={emailApi}
            getFile={getFile}
            fileId={fileId}
            appId={downloadAppId}
          />
        )}
      </AuthShell>
    )
  }

  const title = isEmailFlow
    ? undefined
    : isDevice
      ? isCli
        ? 'Authorize CLI'
        : 'Authorize desktop'
      : showingAccount
        ? 'Your account'
        : mode === 'forgot-password'
          ? 'Reset your password'
          : mode === 'sign-up'
            ? `Create your ${project.name} account`
            : `Sign in to ${project.name}`

  return (
    <AuthShell
      title={title}
      showLegal={!isEmailFlow}
      onBack={isDevice ? () => window.location.replace('/') : undefined}
    >
      {(isDevice || isEmailFlow) && !params ? (
        <div className="flex justify-center py-8" role="status" aria-busy="true">
          <Spinner aria-label="Loading" />
        </div>
      ) : isDevice && !request ? (
        <p role="status" className="m-0 text-center text-sm text-muted-foreground">
          {params?.has('complete')
            ? isCli
              ? 'CLI authorized. You can close this tab.'
              : 'Desktop authorized. You can close this tab.'
            : isCli
              ? 'Start sign-in from your terminal.'
              : 'Start sign-in from the desktop app.'}
        </p>
      ) : !emailApi ? (
        <CredentialsForm
          mode={mode}
          onMode={setMode}
          unavailable="Sign-in is unavailable. Check the app configuration."
        />
      ) : isValidateEmail ? (
        <ValidateEmailView
          api={emailApi}
          emailCode={emailCode}
          onComplete={completeReturn}
          onBack={() => router.replace('/sign-in')}
        />
      ) : isResetPassword ? (
        <ResetPasswordView
          api={emailApi}
          emailCode={emailCode}
          onComplete={completeReturn}
          onRequestNewLink={() => router.replace('/sign-in?mode=forgot-password')}
          onBack={() => router.replace('/sign-in')}
        />
      ) : isConfirmEmailChange ? (
        <ConfirmEmailChangeView
          api={emailApi}
          emailCode={emailCode}
          onComplete={completeReturn}
          onBack={() => router.replace('/sign-in')}
        />
      ) : isDevice && request && connection?.storage ? (
        <DesktopApprovalSection
          api={emailApi}
          request={request}
          token={connection.storage.token}
          isCli={isCli}
        />
      ) : (
        <ActiveAccountSection
          api={emailApi}
          mode={mode}
          onMode={setMode}
          onSignedInChange={setShowingAccount}
          returnTo={effectiveReturnTo}
        />
      )}
    </AuthShell>
  )
}
