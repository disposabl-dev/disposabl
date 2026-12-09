// Native welcome screen, ported from Exact's WelcomeScreen
// (apps/apps/welcome.contract) minus the language menu and desktop
// browser-waiting states (localization skipped; desktop handoff is the
// /sign-in?desktop=… route). Rendered by routes/index.tsx on native
// targets; web keeps the S2 landing in routes/index.web.tsx.

import { Link, useRouter } from 'one'
import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'
import { DisposablMark } from '../brand/DisposablMark'
import { ShowcaseStage } from '../showcase/ShowcaseStage'

const screenStyle = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  width: '100%',
  boxSizing: 'border-box',
  backgroundColor: TOKENS.paper,
  color: TOKENS.ink,
} satisfies One.CSSProperties

const headerStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  flexShrink: 0,
  minHeight: 56,
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 8,
  paddingBottom: 4,
} satisfies One.CSSProperties

const brandTextStyle = {
  fontSize: 17,
  fontWeight: 700,
  lineHeight: '24px',
} satisfies One.CSSProperties

const stageHolderStyle = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  paddingTop: 8,
  paddingBottom: 12,
} satisfies One.CSSProperties

const ctaBlockStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 12,
  width: '100%',
  maxWidth: '28rem',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 10,
  paddingBottom: 'calc(14px + env(safe-area-inset-bottom, 0px))',
  flexShrink: 0,
} satisfies One.CSSProperties

const continueButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  minHeight: 52,
  paddingLeft: 28,
  paddingRight: 28,
  boxSizing: 'border-box',
  border: 0,
  borderRadius: 16,
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
  fontFamily: 'inherit',
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const pricingLinkStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  fontWeight: 600,
  lineHeight: '20px',
  textDecoration: 'underline',
  paddingTop: 4,
  paddingBottom: 4,
} satisfies One.CSSProperties

export function WelcomeScreen() {
  const router = useRouter()

  function goToSignIn() {
    pulse('impact-light')
    router.push('/sign-in')
  }

  return (
    <div data-testid="welcome-screen" style={screenStyle}>
      <header style={headerStyle}>
        <DisposablMark size={26} />
        <span style={brandTextStyle}>Disposabl</span>
      </header>
      <div style={stageHolderStyle}>
        <ShowcaseStage mobile onSelect={() => goToSignIn()} />
      </div>
      <div style={ctaBlockStyle}>
        <button
          type="button"
          data-testid="welcome-continue"
          style={continueButtonStyle}
          onClick={goToSignIn}
        >
          Continue
        </button>
        <Link href="/pricing" style={pricingLinkStyle}>
          View pricing
        </Link>
        {/* Error slot: desktop-waiting errors render here in Exact; the
            native welcome has none in this slice. */}
      </div>
    </div>
  )
}
