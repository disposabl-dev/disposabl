import './Shell.css'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useKeyboardValues } from 'one'
import { ConvexReactClient, ConvexProvider, useConvexAuth, useQuery } from 'convex/react'
import { ConvexAuthProvider, useAuthActions } from '@convex-dev/auth/react'
import { useAppUpdates } from '../hooks/useAppUpdates'
import { authenticationEnabled, convexAuthApi, viewerRef } from '../lib/auth'
import { tokenStorage } from '../lib/authStorage'
import AuthScreen from './AuthScreen'
import { ThreadSheet } from './ThreadSheet'

// Sandboxer tokens (vivek-yast/sandboxer src/index.css): white canvas in
// light, forced black in dark — same look Home had, now as the app frame
// the chat screen fills.
const pageStyle = {
  colorScheme: 'light dark',
  color: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  backgroundColor: 'light-dark(oklch(1 0 0), oklch(0 0 0))',
  boxSizing: 'border-box',
  fontFamily: 'system-ui',
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
} satisfies One.CSSProperties

const headerStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 48,
  flexShrink: 0,
  borderBottom: '1px solid light-dark(oklch(0.922 0 0), oklch(1 0 0 / 10%))',
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 'env(safe-area-inset-top, 0px)',
} satisfies One.CSSProperties

const titleLinkStyle = {
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'inherit',
  textDecoration: 'none',
} satisfies One.CSSProperties

const headerButtonStyle = {
  border: 0,
  borderRadius: 8,
  minHeight: 36,
  padding: '6px 12px',
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  color: 'light-dark(oklch(0.145 0 0), oklch(0.985 0 0))',
  backgroundColor: 'light-dark(oklch(0.97 0 0), oklch(0.269 0 0))',
} satisfies One.CSSProperties

const usernameStyle = {
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
} satisfies One.CSSProperties

const toastStyle = {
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

const centeredStyle = {
  display: 'flex',
  flex: 1,
  minHeight: 0,
  width: '100%',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
  paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
  paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
  boxSizing: 'border-box',
} satisfies One.CSSProperties

// CI injects VITE_CONVEX_URL per deployment (production on main, branch
// preview otherwise); locally .env.example points at the dev deployment.
const convexUrl = process.env.VITE_CONVEX_URL || 'https://patient-giraffe-483.convex.cloud'

function UpdateButton() {
  const { available, updating, applyUpdate } = useAppUpdates()
  if (!available) return null
  return (
    <button
      type="button"
      style={headerButtonStyle}
      disabled={updating}
      onClick={() => void applyUpdate()}
    >
      {updating ? 'Updating…' : 'Update available'}
    </button>
  )
}

/** Username + sign-out controls for the header (auth-enabled shell only). */
function SignedInControls() {
  const viewer = useQuery(viewerRef, {})
  const { signOut } = useAuthActions()
  const [signingOut, setSigningOut] = useState(false)

  return (
    <>
      <span style={usernameStyle}>{viewer ? viewer.name : 'Signed in'}</span>
      <button
        type="button"
        style={headerButtonStyle}
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true)
          void signOut().catch(() => setSigningOut(false))
        }}
      >
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </>
  )
}

function AppFrame({
  children,
  signedInControls,
}: {
  children: ReactNode
  signedInControls: boolean
}) {
  return (
    <>
      <header style={headerStyle}>
        <ThreadSheet />
        <Link href="/" style={titleLinkStyle}>
          Disposabl
        </Link>
        <span style={{ flex: 1 }} />
        <UpdateButton />
        {signedInControls ? <SignedInControls /> : null}
      </header>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          width: '100%',
        }}
      >
        {children}
      </div>
    </>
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
      <div style={centeredStyle}>
        <div role="status" aria-live="polite" style={toastStyle}>
          Loading…
        </div>
      </div>
    )
  }
  if (!isAuthenticated) {
    return (
      <div style={centeredStyle}>
        <AuthScreen />
      </div>
    )
  }
  return <>{children}</>
}

/**
 * App shell shared by every route (see routes/_layout.tsx +
 * routes/_layout.web.tsx): creates the Convex client once, mounts the
 * optional-auth gate when the deployment has opted in, and frames the
 * routed screen under a slim header. This is what sandboxer's App.tsx
 * does with its web-only SidebarProvider shell; the thread list rides
 * along as a one/ui Sheet (see ThreadSheet).
 */
export default function Shell({ children }: { children: ReactNode }) {
  const [client, setClient] = useState<ConvexReactClient>()
  const [error, setError] = useState('')
  // Keyboard avoidance: pad the root frame by the on-screen keyboard's
  // height so the composer, login fields, and message list shrink to the
  // visible area above the keyboard instead of hiding underneath it.
  // Bound through `motion`, this tracks the keyboard's show/hide
  // animation in the renderer without re-rendering on every frame.
  const { height: keyboardHeight } = useKeyboardValues()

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
      <main style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
        <div style={centeredStyle}>
          <div role="status" aria-live="polite" style={errorToastStyle}>
            Convex unavailable: {error}
          </div>
        </div>
      </main>
    )
  }
  if (!client) {
    return (
      <main style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
        <div style={centeredStyle}>
          <div role="status" aria-live="polite" style={toastStyle}>
            Loading…
          </div>
        </div>
      </main>
    )
  }
  if (!authenticationEnabled) {
    // Default mode: no auth provider, no sign-in screen.
    return (
      <main style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
        <ConvexProvider client={client}>
          <AppFrame signedInControls={false}>{children}</AppFrame>
        </ConvexProvider>
      </main>
    )
  }
  return (
    <main style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
      <ConvexAuthProvider
        client={client}
        api={convexAuthApi}
        storage={tokenStorage}
        ambientSignIns={[]}
      >
        <AuthGate>
          <AppFrame signedInControls>{children}</AppFrame>
        </AuthGate>
      </ConvexAuthProvider>
    </main>
  )
}
