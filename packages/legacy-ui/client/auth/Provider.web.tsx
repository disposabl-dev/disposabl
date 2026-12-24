import './menu.web.css'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import {
  InMemoryStorage,
  JWT_STORAGE_KEY,
  REFRESH_TOKEN_STORAGE_KEY,
} from '@convex-dev/auth/browser'
import { ConvexProvider, useConvexAuth } from 'convex/react'
import { Link, useRouteValues, useSearchParams } from 'one'
import { useCurrent, useDerive } from 'one/values'
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { authenticationEnabled } from '../../features'
import { useAppClient, type AuthApi } from './client'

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
  const { pathname, params } = useRouteValues()
  const device = useCurrent(
    useDerive(() => {
      if (pathname.get() !== '/device') return null
      const req = params.get().request
      return typeof req === 'string' && req ? req : null
    }, [pathname, params]),
  )
  const storage = useMemo(() => (device ? desktopStorage() : undefined), [device])
  const value = useMemo(() => ({ api, storage }), [api, storage])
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
      <Connection.Provider value={value}>{children}</Connection.Provider>
    </ConvexAuthProvider>
  )
}

function ConnectedMenu() {
  const { isAuthenticated } = useConvexAuth()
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
  return connection ? <ConnectedMenu /> : null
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
