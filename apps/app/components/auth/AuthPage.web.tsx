import type { AuthApi, EmailAuthApi, EmailFlowKind, Mode } from '@disposabl/kit/client/auth'
import { AuthAlert } from '@disposabl/kit/client/auth/ui/AccountActions'
import { AuthShell as KitAuthShell } from '@disposabl/kit/client/auth/ui/AuthPage'
import {
  useDesktopApproval,
  usePageParams,
  useWebAuth,
  useWebSocialAuth,
} from '@disposabl/kit/client/auth/web'
import { Badge, Field, FieldLabel, Form, FormSubmit, Spinner } from '@disposabl/kit/client/ui'
import { signupPaths } from '@disposabl/kit/routes'
import { useAction, useConvexAuth } from 'convex/react'
import type { FunctionReference } from 'convex/server'
import { usePathname, useRouter } from 'one'
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'
import { authenticationEnabled, project } from '../../lib/features'
import { settingsErrorMessage } from '../../lib/settingsData'
import { DisposablMark } from '../design/Brand'
import { AccountPanel, ConnectedAuthForm, CredentialsForm, EmailFlowView } from './AuthForm'

export type GetFileAction = FunctionReference<
  'action',
  'public',
  { fileId: string; appId?: string },
  string
>

const RETURN_TO_KEY = 'disposabl.auth.returnTo.v1'
const CODE_LENGTH = 8
const EMAIL_FLOWS: Record<string, EmailFlowKind> = {
  '/validate-email': 'validate-email',
  '/reset-password': 'reset-password',
  '/confirm-email-change': 'confirm-email-change',
}

export const sanitizeReturnTo = (raw: string | null | undefined) =>
  raw && /^\/connect\?request=[A-Za-z0-9_-]+$|^\/apps\/[A-Za-z0-9_-]+$/.test(raw) ? raw : undefined

function readStoredReturnTo(): string | undefined {
  if (typeof window === 'undefined') return undefined
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RETURN_TO_KEY) || 'null') as {
      path?: unknown
      ts?: unknown
    } | null
    if (
      typeof parsed?.path === 'string' &&
      typeof parsed?.ts === 'number' &&
      Date.now() - parsed.ts <= 900_000
    ) {
      return sanitizeReturnTo(parsed.path)
    }
    window.localStorage.removeItem(RETURN_TO_KEY)
  } catch {}
  return undefined
}

function writeStoredReturnTo(value?: string) {
  if (typeof window === 'undefined') return
  try {
    if (value)
      window.localStorage.setItem(RETURN_TO_KEY, JSON.stringify({ path: value, ts: Date.now() }))
    else window.localStorage.removeItem(RETURN_TO_KEY)
  } catch {}
}

const LoadingBox = ({ label }: { label: string }) => (
  <div className="flex justify-center py-8" role="status" aria-busy="true">
    <Spinner aria-label={label} />
  </div>
)

function WebSignInSection(p: {
  api: EmailAuthApi
  mode: Mode
  onMode: (m: Mode) => void
  waiting?: boolean
}) {
  const s = useWebSocialAuth(p.api as unknown as AuthApi)
  return (
    <ConnectedAuthForm
      {...p}
      waiting={p.waiting || s.waiting}
      unavailable={s.unavailable}
      social={s.social}
    />
  )
}

function DeviceCodeInput(p: {
  value: string[]
  onChange: (next: string[]) => void
  disabled: boolean
  label: string
}) {
  const refs = useRef<Array<HTMLInputElement | null>>([])
  useEffect(() => refs.current[0]?.focus(), [])

  const focusBox = (i: number) => {
    const el = refs.current[Math.max(0, Math.min(CODE_LENGTH - 1, i))]
    el?.focus()
    el?.select()
  }
  const setChar = (i: number, ch: string) => {
    const next = [...p.value]
    next[i] = ch
    p.onChange(next)
  }
  const apply = (startIndex: number, raw: string) => {
    const cleaned = raw
      .replace(/[^a-fA-F0-9]/g, '')
      .toUpperCase()
      .slice(0, CODE_LENGTH)
    if (!cleaned) return
    const next = [...p.value]
    const start = cleaned.length >= CODE_LENGTH ? 0 : startIndex
    for (let i = 0; i < cleaned.length && start + i < CODE_LENGTH; i++)
      next[start + i] = cleaned[i]!
    p.onChange(next)
    const empty = next.findIndex((c, idx) => idx >= start + cleaned.length && !c)
    focusBox(empty !== -1 ? empty : Math.min(CODE_LENGTH - 1, start + cleaned.length))
  }
  const onKeyDown = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    const move: Record<string, number> = {
      ArrowLeft: i - 1,
      ArrowRight: i + 1,
      Home: 0,
      End: CODE_LENGTH - 1,
    }
    if (e.key in move) {
      e.preventDefault()
      focusBox(move[e.key]!)
    } else if (e.key === 'Delete') {
      e.preventDefault()
      setChar(i, '')
    } else if (e.key === 'Backspace') {
      e.preventDefault()
      if (p.value[i]) setChar(i, '')
      else if (i > 0) {
        setChar(i - 1, '')
        focusBox(i - 1)
      }
    }
  }
  const onCopy = (e: ClipboardEvent<HTMLInputElement>) => {
    const s = p.value.join('')
    if (!s) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s)
  }

  return (
    <div className="flex items-center justify-center gap-1.5" role="group" aria-label={p.label}>
      {p.value.map((char, index) => (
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
            aria-label={`${p.label} character ${index + 1} of ${CODE_LENGTH}`}
            value={char}
            disabled={p.disabled}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) =>
              e.currentTarget.value ? apply(index, e.currentTarget.value) : setChar(index, '')
            }
            onKeyDown={(e) => onKeyDown(index, e)}
            onPaste={(e) => {
              e.preventDefault()
              apply(index, e.clipboardData.getData('text'))
            }}
            onCopy={onCopy}
          />
        </Fragment>
      ))}
    </div>
  )
}

function DesktopApprovalSection(p: {
  api: EmailAuthApi
  request: string
  token: () => string | null
  isCli: boolean
}) {
  const approval = useDesktopApproval({
    api: p.api as unknown as AuthApi,
    request: p.request,
    token: p.token,
  })
  const [chars, setChars] = useState<string[]>(() => Array<string>(CODE_LENGTH).fill(''))
  const [mode, setMode] = useState<Mode>('sign-in')
  const codeLabel = p.isCli ? 'Code shown in your terminal' : 'Code shown in the desktop app'

  if (approval.loading) return <LoadingBox label="Loading desktop sign-in" />
  if (approval.expired) {
    return (
      <p role="status" className="m-0 text-center text-sm text-muted-foreground">
        {p.isCli
          ? 'This sign-in request has ended. Run login again in your terminal.'
          : 'This request has ended. Start again from the desktop app.'}
      </p>
    )
  }
  if (!approval.isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          {p.isCli ? 'Sign in to authorize the CLI.' : 'Sign in for the desktop app.'} Only continue
          if you started this request.
        </p>
        <WebSignInSection api={p.api} mode={mode} onMode={setMode} />
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-1.5 text-center">
        {approval.account?.label && <Badge variant="secondary">{approval.account.label}</Badge>}
        <p className="m-0 text-sm leading-relaxed text-muted-foreground">
          Only approve a {p.isCli ? 'terminal' : 'computer'} you trust.
        </p>
      </div>
      <Form className="gap-3.5" onFormSubmit={() => void approval.submit()}>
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
        {approval.error && <AuthAlert>{approval.error}</AuthAlert>}
        <FormSubmit size="lg" className="w-full" disabled={!approval.ready}>
          {approval.pending ? 'Authorizing…' : `Authorize ${p.isCli ? 'CLI' : 'desktop'}`}
        </FormSubmit>
      </Form>
    </div>
  )
}

function ActiveAccountSection(p: {
  api: EmailAuthApi
  mode: Mode
  onMode: (m: Mode) => void
  onSignedInChange: (v: boolean) => void
  returnTo?: string
}) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  const showingAccount = !isLoading && isAuthenticated && !p.returnTo

  useEffect(() => {
    p.onSignedInChange(showingAccount)
    return () => p.onSignedInChange(false)
  }, [showingAccount, p.onSignedInChange])

  useEffect(() => {
    if (!isLoading && isAuthenticated && p.returnTo) {
      writeStoredReturnTo()
      router.replace(p.returnTo)
    }
  }, [isLoading, isAuthenticated, p.returnTo, router])

  return showingAccount ? (
    <AccountPanel api={p.api} />
  ) : (
    <WebSignInSection
      api={p.api}
      mode={p.mode}
      onMode={p.onMode}
      waiting={isLoading || isAuthenticated}
    />
  )
}

function DownloadSection(p: {
  api: EmailAuthApi
  getFile: GetFileAction
  fileId: string
  appId?: string
}) {
  const resolve = useAction(p.getFile)
  const { isAuthenticated, isLoading } = useConvexAuth()
  const [mode, setMode] = useState<Mode>('sign-in')
  const [state, setState] = useState<'loading' | 'ready' | 'auth_required' | 'failed'>('loading')

  useEffect(() => {
    if (isLoading) return
    if (!isAuthenticated && !p.appId) return setState('auth_required')
    let active = true
    setState('loading')
    resolve({ fileId: p.fileId, ...(p.appId && { appId: p.appId }) }).then(
      (url) => {
        if (active) {
          setState('ready')
          window.location.replace(url)
        }
      },
      (err: unknown) => {
        if (!active) return
        setState(
          !isAuthenticated && /sign in/i.test(settingsErrorMessage(err, ''))
            ? 'auth_required'
            : 'failed',
        )
      },
    )
    return () => {
      active = false
    }
  }, [p.appId, p.fileId, isAuthenticated, isLoading, resolve])

  if (state === 'auth_required' && !isLoading && !isAuthenticated) {
    return (
      <div className="flex flex-col gap-4">
        <p className="m-0 text-center text-sm leading-relaxed text-muted-foreground">
          Sign in to download this build.
        </p>
        <WebSignInSection api={p.api} mode={mode} onMode={setMode} />
      </div>
    )
  }
  if (state === 'loading') return <LoadingBox label="Preparing download" />
  if (state === 'failed')
    return <AuthAlert>Build unavailable. Check your access or try again.</AuthAlert>
  const retryHref = `/download?file=${encodeURIComponent(p.fileId)}${p.appId ? `&app=${encodeURIComponent(p.appId)}` : ''}`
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
  const emailFlow = EMAIL_FLOWS[path]
  const request = params?.get('request')
  const fileId = params?.get('file')
  const downloadAppId = params?.get('app') ?? undefined
  const isCli = params?.get('client') === 'cli'
  const modeParam = params?.get('mode')
  const initialMode: Mode =
    modeParam === 'forgot-password'
      ? 'forgot-password'
      : signupPaths.includes(path) && modeParam !== 'sign-in'
        ? 'sign-up'
        : 'sign-in'
  const [mode, setMode] = useState<Mode>(initialMode)
  const [showingAccount, setShowingAccount] = useState(false)

  const safeReturnTo = sanitizeReturnTo(returnTo)
  const effectiveReturnTo = safeReturnTo ?? readStoredReturnTo()
  useEffect(() => {
    if (safeReturnTo) writeStoredReturnTo(safeReturnTo)
  }, [safeReturnTo])
  useEffect(() => setMode(initialMode), [initialMode])

  if (!authenticationEnabled) return null
  const emailApi = connection?.api as unknown as EmailAuthApi | undefined

  const title = isDownload
    ? 'Download build'
    : emailFlow
      ? undefined
      : isDevice
        ? `Authorize ${isCli ? 'CLI' : 'desktop'}`
        : showingAccount
          ? 'Your account'
          : mode === 'forgot-password'
            ? 'Reset your password'
            : mode === 'sign-up'
              ? `Create your ${project.name} account`
              : `Sign in to ${project.name}`

  const body = isDownload ? (
    !params ? (
      <LoadingBox label="Loading" />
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
    )
  ) : (isDevice || emailFlow) && !params ? (
    <LoadingBox label="Loading" />
  ) : isDevice && !request ? (
    <p role="status" className="m-0 text-center text-sm text-muted-foreground">
      {params?.has('complete')
        ? `${isCli ? 'CLI' : 'Desktop'} authorized. You can close this tab.`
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
  ) : emailFlow ? (
    <EmailFlowView
      flow={emailFlow}
      api={emailApi}
      emailCode={params?.get('code')?.trim() ?? ''}
      onComplete={() => {
        writeStoredReturnTo()
        router.replace(effectiveReturnTo || '/')
      }}
      onRequestNewLink={() => router.replace('/sign-in?mode=forgot-password')}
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
  )

  return (
    <div className="ds-desktop-surface">
      <KitAuthShell
        appName={project.name}
        logo={<DisposablMark size={38} />}
        title={title}
        showLegalFooter={!emailFlow && !isDownload}
        onBack={isDevice ? () => window.location.replace('/') : undefined}
      >
        {body}
      </KitAuthShell>
    </div>
  )
}
