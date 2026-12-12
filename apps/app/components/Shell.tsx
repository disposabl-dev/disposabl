import './Shell.css'
import { Component, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, One, usePathname, useKeyboardValues } from 'one'
import { ConvexReactClient, useConvexAuth } from 'convex/react'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { AppFrame } from './Navigation'
import { convexUrl } from '../hooks/useProjects'
import { examples } from '../lib/examples'
import { convexAuthApi } from '../lib/auth'
import { tokenStorage } from '../lib/authStorage'
import AuthScreen, { SignInProvider } from './AuthScreen'

const pageStyle = {
  color: 'var(--ink)',
  backgroundColor: 'var(--paper)',
  fontFamily: 'system-ui',
  display: 'flex',
  flexDirection: 'column',
} satisfies One.CSSProperties

const toastStyle = {
  padding: '10px 16px',
  borderRadius: 12,
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
  color: 'var(--muted)',
  backgroundColor: 'transparent',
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

class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="page stack" role="alert">
        <h2>We couldn’t open this page</h2>
        <p className="muted">Check your connection or choose another app.</p>
        <div className="cluster">
          <button className="secondary" onClick={() => this.setState({ failed: false })}>
            Try again
          </button>
          <Link className="quiet" href="/">
            Go home
          </Link>
        </div>
      </div>
    )
  }
}

function isPublicPage(path: string) {
  return (
    path === '/' || path === '/downloads' || examples.some((item) => path === '/apps/' + item.id)
  )
}

function AuthGate({ children }: { children: ReactNode }) {
  const path = usePathname()
  const { isLoading, isAuthenticated } = useConvexAuth()
  if (isPublicPage(path)) return <>{children}</>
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
        <div className="auth">
          <AuthScreen />
        </div>
      </div>
    )
  }
  return <>{children}</>
}

export default function Shell({ children }: { children: ReactNode }) {
  const path = usePathname()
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
      <main className="shell" style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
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
      <main className="shell" style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
        <div style={centeredStyle}>
          <div role="status" aria-live="polite" style={toastStyle}>
            Loading…
          </div>
        </div>
      </main>
    )
  }
  return (
    <main className="shell" style={pageStyle} motion={{ paddingBottom: keyboardHeight }}>
      <ConvexAuthProvider
        client={client}
        api={convexAuthApi}
        storage={tokenStorage}
        ambientSignIns={[]}
      >
        {One.platform === 'macos' ? (
          // Keep the native scroll view mounted when switching routes or signing in.
          // Replacing it on navigation leaves the new AppKit document blank.
          <SignInProvider>
            <AppFrame showContinue={isPublicPage(path)}>
              <PageBoundary key={path}>
                <AuthGate>{children}</AuthGate>
              </PageBoundary>
            </AppFrame>
          </SignInProvider>
        ) : (
          <PageBoundary key={path}>
            <AuthGate>
              <SignInProvider>
                <AppFrame>{children}</AppFrame>
              </SignInProvider>
            </AuthGate>
          </PageBoundary>
        )}
      </ConvexAuthProvider>
    </main>
  )
}
