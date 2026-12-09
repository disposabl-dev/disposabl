// Sign-in screen (S3 UI + stub state machine). Backend auth does not
// exist yet, so submits are stubs: password/Google surface
// "Authentication is not available yet." — the real Convex auth wiring
// replaces the handlers below in a later slice without touching the
// AuthSheetContent/DesktopHandoffPage components.
//
// ?desktop=<request> renders the desktop handoff page (signed-out state:
// AuthSheetContent inside the handoff card); otherwise a centered card.
// Same component on web + native for now — Dialog adaptive presentation
// arrives with the settings/auth-gating slice.

import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'one'
import { pulse } from '../lib/prefsStorage'
import { TOKENS } from '../lib/tokens'
import { AuthSheetContent } from '../components/auth/AuthSheetContent'
import { DesktopHandoffPage } from '../components/auth/DesktopHandoffPage'

const UNAVAILABLE_ERROR = 'Authentication is not available yet.'

const outerStyle = {
  width: '100%',
  display: 'flex',
  justifyContent: 'center',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 32,
  paddingBottom: 'calc(48px + env(safe-area-inset-bottom, 0px))',
  boxSizing: 'border-box',
} satisfies One.CSSProperties

const cardStyle = {
  width: '100%',
  maxWidth: '26rem',
  padding: 24,
  boxSizing: 'border-box',
  borderRadius: 18,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  alignSelf: 'flex-start',
} satisfies One.CSSProperties

export default function SignIn() {
  const searchParams = useSearchParams()
  const desktop = searchParams.get('desktop') !== null

  const [creating, setCreating] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [googlePending, setGooglePending] = useState(false)
  const googleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (googleTimer.current !== undefined) clearTimeout(googleTimer.current)
    }
  }, [])

  function cancelGoogle() {
    if (googleTimer.current !== undefined) clearTimeout(googleTimer.current)
    googleTimer.current = undefined
    setGooglePending(false)
  }

  function submitGoogle() {
    if (googlePending) return
    pulse('selection')
    setError('')
    setGooglePending(true)
    googleTimer.current = setTimeout(() => {
      googleTimer.current = undefined
      setGooglePending(false)
      pulse('error')
      setError(UNAVAILABLE_ERROR)
    }, 800)
  }

  function submitPassword() {
    // Stub: real Convex password auth lands in a later slice.
    pulse('error')
    setError(UNAVAILABLE_ERROR)
  }

  function toggleCreate() {
    pulse('selection')
    setCreating((current) => !current)
    setError('')
  }

  const sheet = (
    <AuthSheetContent
      title={creating ? 'Create an account' : desktop ? 'Sign in to Disposabl Desktop' : 'Continue to Disposabl'}
      subtitle={desktop ? 'Approve this sign-in request to return to the desktop app.' : ''}
      creating={creating}
      authReady
      authBusy={false}
      authError={error}
      googleAvailable
      googlePending={googlePending}
      username={username}
      password={password}
      onEditUsername={(value) => {
        setUsername(value)
        setError('')
      }}
      onEditPassword={(value) => {
        setPassword(value)
        setError('')
      }}
      onSubmitPassword={submitPassword}
      onSubmitGoogle={submitGoogle}
      onCancelGoogle={cancelGoogle}
      onToggleCreate={toggleCreate}
    />
  )

  if (desktop) {
    return (
      <DesktopHandoffPage
        error={error}
        onApprove={() => {
          pulse('error')
          setError(UNAVAILABLE_ERROR)
        }}
        onSwitchAccount={toggleCreate}
      >
        {sheet}
      </DesktopHandoffPage>
    )
  }

  return (
    <section style={outerStyle}>
      <div style={cardStyle}>{sheet}</div>
    </section>
  )
}
