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
import { Link, usePathname, useRouter, useSearchParams } from 'one'
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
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
  const storage = useMemo(desktopStorage, [device])
  if (!client || (typeof window !== 'undefined' && window.top !== window.self)) return children
  if (!authenticationEnabled) return <ConvexProvider client={client}>{children}</ConvexProvider>
  return (
    <ConvexAuthProvider
      key={device ?? 'web'}
      api={api}
      client={client}
      storage={device ? storage : undefined}
      storageNamespace={device ? client.url + device : undefined}
    >
      <Connection.Provider value={{ api, storage: device ? storage : undefined }}>
        {children}
      </Connection.Provider>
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

function DesktopApproval({
  api,
  request,
  token,
}: {
  api: AuthApi
  request: string
  token: () => string | null
}) {
  const status = useQuery(api.desktopStatus, { request })
  const { isAuthenticated, isLoading } = useConvexAuth()
  const account = useQuery(api.account, isAuthenticated ? {} : 'skip')
  const approve = useMutation(api.approveDesktop)
  const { signOut } = useAuthActions()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)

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
    return <p role="status">This request has ended. Start again from the desktop app.</p>
  if (!isAuthenticated) {
    return (
      <div className="auth-body">
        <p>Sign in for the desktop app. Only continue if you started this request.</p>
        <WebSignIn api={api} initialMode="sign-in" />
      </div>
    )
  }
  return (
    <div className="auth-body">
      <h2>Authorize desktop</h2>
      <p>
        This will sign the requesting computer in as <strong>{account?.label}</strong>. Only approve
        a computer you trust.
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (pending || !account) return
          setPending(true)
          setError(undefined)
          try {
            const refresh = token()
            if (!refresh) throw new Error('Session unavailable')
            const sealed = await sealSession(status.publicKey, refresh)
            const result = await approve({ id: status.id, code: code.trim().toUpperCase(), sealed })
            if (result === 'approved') {
              // Destroy this tab's temporary client before it can refresh again.
              window.location.replace('/device?complete=1')
              return
            }
            setError(
              result === 'incorrect' ? 'Check the code on your computer.' : 'This request expired.',
            )
          } catch {
            setError('Couldn’t authorize this computer. Try again.')
          }
          setPending(false)
        }}
      >
        <label>
          Code shown in the desktop app
          <input
            name="code"
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
            autoComplete="off"
            maxLength={8}
            required
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button
          className="auth-primary"
          type="submit"
          disabled={!account || pending || code.length !== 8}
        >
          Authorize desktop
        </button>
      </form>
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

function Menu({ signedIn }: { signedIn: boolean }) {
  return (
    <div className="auth-menu">
      {signedIn ? (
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

function ConnectedMenu({ api }: { api: AuthApi }) {
  const { isAuthenticated } = useConvexAuth()
  // Keep the provider query warm while the user is on the home page.
  const methods = useQuery(api.providers)
  if (methods?.enabled === false) return null
  return <Menu signedIn={isAuthenticated} />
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
            ? 'Desktop authorized. You can close this tab.'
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
        <DesktopApproval api={connection.api} request={request} token={connection.storage.token} />
      ) : (
        <ActivePanel key={initial} api={connection.api} mode={initial} returnTo={returnTo} />
      )}
    </AccountDialog>
  )
}
