import './Home.css'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useAppUpdates } from '../hooks/useAppUpdates'
import { ConvexReactClient, ConvexProvider, useConvex, useConvexAuth, useQuery } from 'convex/react'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import type { FunctionReference } from 'convex/server'
import { authenticationEnabled, convexAuthApi, viewerRef } from '../lib/auth'
import { tokenStorage } from '../lib/authStorage'
import AuthScreen from './AuthScreen'

const title = 'Disposabl'
const pageStyle = {
  colorScheme: 'light dark',
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#fff, #1c1c1e)',
  boxSizing: 'border-box',
  fontFamily: 'system-ui',
  minHeight: '100vh',
  padding: 24,
  paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
  paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
} satisfies One.CSSProperties

const buttonStyle = {
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#eee, #3a3a3c)',
  border: 0,
  borderRadius: 12,
  minHeight: 44,
  minWidth: 64,
  padding: '10px 16px',
  fontFamily: 'inherit',
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
} satisfies One.CSSProperties

const toastStyle = {
  marginTop: 16,
  padding: '10px 16px',
  borderRadius: 12,
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
  color: 'light-dark(#14532d, #bbf7d0)',
  backgroundColor: 'light-dark(rgba(22, 163, 74, 0.12), rgba(74, 222, 128, 0.18))',
} satisfies One.CSSProperties

const errorToastStyle = {
  ...toastStyle,
  color: 'light-dark(#7f1d1d, #fecaca)',
  backgroundColor: 'light-dark(rgba(220, 38, 38, 0.12), rgba(248, 113, 113, 0.18))',
} satisfies One.CSSProperties

const signedInBarStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  marginBottom: 24,
  fontSize: 15,
  fontWeight: 600,
  lineHeight: '20px',
} satisfies One.CSSProperties

// CI injects VITE_CONVEX_URL per deployment (production on main, branch
// preview otherwise); locally .env.example points at the dev deployment.
const convexUrl = process.env.VITE_CONVEX_URL || 'https://patient-giraffe-483.convex.cloud'

// packages/backend/convex/ping.ts. References are built by hand (see the
// import note above): at runtime one is `{ [Symbol.for('functionName')]: name }`.
const pingRef = { [Symbol.for('functionName')]: 'ping:ping' } as unknown as FunctionReference<
  'query',
  'public',
  Record<string, never>,
  string
>

function PingButton() {
  const convex = useConvex()
  const [busy, setBusy] = useState(false)
  const [pong, setPong] = useState('')
  const [error, setError] = useState('')

  async function ping() {
    setBusy(true)
    setPong('')
    setError('')
    try {
      setPong(await convex.query(pingRef, {}))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'unknown error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        style={{ ...buttonStyle, marginTop: 12 }}
        disabled={busy}
        onClick={() => void ping()}
      >
        {busy ? 'Pinging…' : 'Ping'}
      </button>
      {pong ? (
        <div role="status" aria-live="polite" style={toastStyle}>
          {pong}
        </div>
      ) : null}
      {error ? (
        <div role="status" aria-live="polite" style={errorToastStyle}>
          Ping failed: {error}
        </div>
      ) : null}
    </>
  )
}

/** Username + sign-out row shown above the app when auth is enabled. */
function SignedInBar() {
  const viewer = useQuery(viewerRef, {})
  const { signOut } = useAuthActions()
  const [signingOut, setSigningOut] = useState(false)

  return (
    <div style={signedInBarStyle}>
      <span>{viewer ? `Signed in as ${viewer.name}` : 'Signed in'}</span>
      <button
        type="button"
        style={buttonStyle}
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true)
          void signOut().catch(() => setSigningOut(false))
        }}
      >
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  )
}

/**
 * Gate for the signed-in app. While the stored session is being restored
 * (refresh-token exchange) this shows a holding state instead of flashing
 * either the sign-in screen or protected content; signed-out users get the
 * sign-in screen and never see the app children.
 */
function AuthGate({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  if (isLoading) {
    return (
      <div role="status" aria-live="polite" style={toastStyle}>
        Loading…
      </div>
    )
  }
  if (!isAuthenticated) {
    return <AuthScreen />
  }
  return <>{children}</>
}

function HomeContent() {
  const [count, setCount] = useState(0)
  const { available, updating, applyUpdate } = useAppUpdates()

  return (
    <>
      <h1 style={{ margin: '0 0 16px', fontSize: 34, lineHeight: '41px' }}>{title}</h1>
      <button type="button" style={buttonStyle} onClick={() => setCount((current) => current + 1)}>
        Count {count}
      </button>
      <PingButton />
      {available ? (
        <button
          type="button"
          style={{ ...buttonStyle, marginTop: 12 }}
          disabled={updating}
          onClick={() => void applyUpdate()}
        >
          {updating ? 'Updating…' : 'Update available — tap to restart'}
        </button>
      ) : null}
    </>
  )
}

export default function Home() {
  const [client, setClient] = useState<ConvexReactClient>()
  const [error, setError] = useState('')

  useEffect(() => {
    try {
      const created = new ConvexReactClient(convexUrl)
      setClient(created)
      return () => {
        created.close()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'unknown error')
    }
  }, [])

  if (error) {
    return (
      <main style={pageStyle}>
        <div role="status" aria-live="polite" style={errorToastStyle}>
          Convex unavailable: {error}
        </div>
      </main>
    )
  }
  if (!client) {
    return (
      <main style={pageStyle}>
        <button type="button" style={{ ...buttonStyle, marginTop: 12 }} disabled>
          Ping
        </button>
      </main>
    )
  }
  if (!authenticationEnabled) {
    // Default mode: identical to before optional auth existed.
    return (
      <main style={pageStyle}>
        <ConvexProvider client={client}>
          <HomeContent />
        </ConvexProvider>
      </main>
    )
  }
  return (
    <main style={pageStyle}>
      <ConvexAuthProvider
        client={client}
        api={convexAuthApi}
        storage={tokenStorage}
        ambientSignIns={[]}
      >
        <AuthGate>
          <SignedInBar />
          <HomeContent />
        </AuthGate>
      </ConvexAuthProvider>
    </main>
  )
}
