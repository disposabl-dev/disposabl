import { AccountDialog } from './Dialog.web'
import { LegalAgreement } from '../legal/Legal.web'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import {
  InMemoryStorage,
  JWT_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
} from '@convex-dev/auth/browser'
import { useSignInWithApple } from '@convex-dev/auth/methods/apple/react'
import { useSignInWithGoogle } from '@convex-dev/auth/methods/google/react'
import { useOauth } from '@convex-dev/auth/methods/oauth/react'
import { ConvexProvider, useConvexAuth, useMutation, useQuery } from 'convex/react'
import { Field, Form } from 'one/ui'
import { Link, usePathname, useRouter, useSearchParams } from 'one'
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { authenticationEnabled } from '../../features'
import { signupPaths } from '../../routes'
import { Account, AuthForm, Credentials } from './Form'
import { sealSession } from './transfer'
import { useAppClient, useCancel, type AuthApi, type Mode } from './client'

// Isolate a fresh desktop login from any browser account. Only OAuth state
// survives the provider redirect, and only in the initiating tab.
function desktopStorage() {
  const memory = new InMemoryStorage()
  let refresh: string | null = null
  function store(key: string) {
    return key.startsWith(JWT_STORAGE_KEY) || key.startsWith(REFRESH_TOKEN_STORAGE_KEY)
      ? memory
      : window.sessionStorage
  }
  return {
    token: () => refresh,
    getItem: (key: string) => store(key).getItem(key),
    setItem(key: string, value: string) {
      if (key.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = value
      store(key).setItem(key, value)
    },
    removeItem(key: string) {
      if (key.startsWith(REFRESH_TOKEN_STORAGE_KEY)) refresh = null
      store(key).removeItem(key)
    },
  }
}

const Connection = createContext<{
  api: AuthApi
  storage?: ReturnType<typeof desktopStorage>
} | null>(null)
export const useWebAuth = () => useContext(Connection)

export function WebAuthProvider({ api, children }: { api: AuthApi; children: ReactNode }) {
  const client = useAppClient()
  const request = useSearchParams().get('request')
  const device = usePathname() === '/device' ? request : null
  const storage = useMemo(() => (device ? desktopStorage() : undefined), [device])
  if (!client || (typeof window !== 'undefined' && window.top !== window.self)) return children
  if (!authenticationEnabled) return <ConvexProvider client={client}>{children}</ConvexProvider>
  return (
    <ConvexAuthProvider
      key={device ?? 'web'}
      api={api}
      client={client}
      storage={storage}
      storageNamespace={device ? client.url + device : undefined}
    >
      <Connection.Provider value={{ api, storage }}>{children}</Connection.Provider>
    </ConvexAuthProvider>
  )
}

function WebSignIn({
  api,
  initialMode,
  waiting,
}: {
  api: AuthApi
  initialMode: Mode
  waiting?: boolean
}) {
  const [mode, setMode] = useState(initialMode)
  const methods = useQuery(api.providers)
  const google = useSignInWithGoogle(api)
  const apple = useSignInWithApple(api)
  const { flowError } = useOauth()
  const supported =
    !!methods?.enabled &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!window.crypto?.subtle &&
    methods.site === window.location.origin
  return (
    <AuthForm
      api={api}
      agreement={<LegalAgreement />}
      waiting={waiting || methods === undefined}
      unavailable={methods?.enabled === false ? 'Sign-in is unavailable.' : undefined}
      mode={mode}
      onMode={setMode}
      social={{
        google: supported && methods.google,
        apple: supported && methods.apple,
        async signIn(provider) {
          const result = await (provider === 'google' ? google : apple).signIn()
          if (result.status !== 'redirect') throw new Error('Provider unavailable')
        },
        error: flowError
          ? flowError.error === 'ACCESS_DENIED'
            ? 'Sign-in was cancelled.'
            : 'Sign-in expired or failed. Please try again.'
          : undefined,
      }}
    />
  )
}

const CODE_LENGTH = 8
const cleanDeviceCode = (raw: string) =>
  raw
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase()
    .slice(0, CODE_LENGTH)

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
      next[start + i] = cleaned[i]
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
    const formatted =
      joined.length > 4 ? `${joined.slice(0, 4)}-${joined.slice(4)}` : joined
    e.clipboardData.setData('text/plain', formatted)
  }

  return (
    <div className="auth-code-boxes" role="group" aria-label={label}>
      {value.map((char, index) => (
        <Fragment key={index}>
          {index === 4 && (
            <span className="auth-code-dash" aria-hidden="true">
              -
            </span>
          )}
          <input
            ref={(el) => {
              refs.current[index] = el
            }}
            type="text"
            inputMode="text"
            className="auth-code-box"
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

function DesktopApproval({
  api,
  request,
  token,
  isCli,
}: {
  api: AuthApi
  request: string
  token: () => string | null
  isCli: boolean
}) {
  const status = useQuery(api.desktopStatus, { request })
  const { isAuthenticated, isLoading } = useConvexAuth()
  const account = useQuery(api.account, isAuthenticated ? {} : 'skip')
  const approve = useMutation(api.approveDesktop)
  const { signOut } = useAuthActions()
  const [chars, setChars] = useState<string[]>(() => Array<string>(CODE_LENGTH).fill(''))
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const code = chars.join('')
  const ready = !!account && !pending && /^[A-F0-9]{8}$/.test(code)
  const targetLabel = isCli ? 'CLI' : 'desktop'
  const codeLabel = isCli ? 'Code shown in your terminal' : 'Code shown in the desktop app'

  useCancel(
    isAuthenticated && status && !status.approved
      ? (close) => {
          if (pending) return
          setPending(true)
          // Leaving this page also discards its isolated in-memory session.
          void signOut().then(close, close)
        }
      : undefined,
  )

  if (status === undefined || isLoading) return <div role="status" aria-busy="true" />
  if (!status || status.approved)
    return (
      <p role="status">
        {isCli
          ? 'This sign-in request has ended. Run login again in your terminal.'
          : 'This request has ended. Start again from the desktop app.'}
      </p>
    )
  if (!isAuthenticated) {
    return (
      <div className="auth-body">
        <p>
          {isCli
            ? 'Sign in to authorize the CLI. Only continue if you started this request.'
            : 'Sign in for the desktop app. Only continue if you started this request.'}
        </p>
        <WebSignIn api={api} initialMode="sign-in" />
      </div>
    )
  }
  return (
    <div className="auth-body">
      <h2>Authorize {targetLabel}</h2>
      <p>
        {isCli ? (
          <>
            This will sign the CLI in as <strong>{account?.label}</strong>. Only approve a terminal
            you trust.
          </>
        ) : (
          <>
            This will sign the requesting computer in as <strong>{account?.label}</strong>. Only
            approve a computer you trust.
          </>
        )}
      </p>
      <Form.Root
        onFormSubmit={async () => {
          if (!ready) return
          setPending(true)
          setError(undefined)
          try {
            const refresh = token()
            if (!refresh) throw new Error('Session unavailable')
            const sealed = await sealSession(status.publicKey, refresh)
            const result = await approve({ id: status.id, code, sealed })
            if (result === 'approved') {
              // Destroy this tab's temporary client before it can refresh again.
              window.location.replace(isCli ? '/device?complete=1&client=cli' : '/device?complete=1')
              return
            }
            setError(
              result === 'incorrect'
                ? isCli
                  ? 'Check the code in your terminal.'
                  : 'Check the code on your computer.'
                : 'This request expired.',
            )
          } catch {
            setError(`Couldn’t authorize this ${isCli ? 'CLI session' : 'computer'}. Try again.`)
          }
          setPending(false)
        }}
      >
        <Field.Root className="auth-field" name="code">
          <Field.Label>{codeLabel}</Field.Label>
          <DeviceCodeInput
            value={chars}
            onChange={(next) => {
              setChars(next)
              if (error) setError(undefined)
            }}
            disabled={pending}
            label={codeLabel}
          />
        </Field.Root>
        {error && <p role="alert">{error}</p>}
        <Form.Submit className="auth-primary" disabled={!ready}>
          Authorize {targetLabel}
        </Form.Submit>
      </Form.Root>
    </div>
  )
}

function ActivePanel({ api, mode, returnTo }: { api: AuthApi; mode: Mode; returnTo?: string }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const router = useRouter()
  useEffect(() => {
    if (!isLoading && isAuthenticated && returnTo) router.replace(returnTo)
  }, [isLoading, isAuthenticated, returnTo, router])
  if (!isLoading && isAuthenticated && !returnTo) return <Account api={api} />
  return <WebSignIn api={api} initialMode={mode} waiting={isLoading || isAuthenticated} />
}

function ConnectedMenu({ api }: { api: AuthApi }) {
  const { isAuthenticated } = useConvexAuth()
  // Keep the provider query warm while the user is on the home page.
  const methods = useQuery(api.providers)
  if (methods?.enabled === false) return null
  return (
    <div className="auth-menu">
      {isAuthenticated ? (
        <Link href="/sign-in">Account</Link>
      ) : (
        <>
          <Link href="/sign-in">Sign in</Link>
          <Link href="/get-started" className="auth-cta">
            Get started
          </Link>
        </>
      )}
    </div>
  )
}

export function WebAuthMenu() {
  const connection = useWebAuth()
  return connection ? <ConnectedMenu api={connection.api} /> : null
}

// Static HTML has no query string. Keep the first browser render identical,
// while the provider above isolates device sessions from the very start.
const subscribe = () => () => {}
export function usePageParams() {
  const params = useSearchParams()
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  )
  return ready ? params : null
}

export function WebAuthOverlay({ appName, returnTo }: { appName: string; returnTo?: string }) {
  const path = usePathname()
  const params = usePageParams()
  const device = path === '/device'
  const request = params?.get('request')
  const isCli = params?.get('client') === 'cli'
  const signup = signupPaths.includes(path)
  const initial = signup && !returnTo && params?.get('mode') !== 'sign-in' ? 'sign-up' : 'sign-in'
  const [mode, setMode] = useState<Mode>()
  const connection = useWebAuth()
  if (!authenticationEnabled) return null
  return (
    <AccountDialog
      label={appName + ' account'}
      onClose={device ? () => window.location.replace('/') : undefined}
    >
      {device && !params ? (
        <div role="status" aria-busy="true" />
      ) : device && !request ? (
        <p role="status">
          {params?.has('complete')
            ? isCli
              ? 'CLI authorized. You can close this tab.'
              : 'Desktop authorized. You can close this tab.'
            : isCli
              ? 'Start sign-in from your terminal.'
              : 'Start sign-in from the desktop app.'}
        </p>
      ) : !connection ? (
        <Credentials
          mode={mode ?? initial}
          onMode={setMode}
          agreement={<LegalAgreement />}
          unavailable="Sign-in is unavailable. Check the app configuration."
        />
      ) : device && request && connection.storage ? (
        <DesktopApproval
          api={connection.api}
          request={request}
          token={connection.storage.token}
          isCli={isCli}
        />
      ) : (
        <ActivePanel key={initial} api={connection.api} mode={initial} returnTo={returnTo} />
      )}
    </AccountDialog>
  )
}
