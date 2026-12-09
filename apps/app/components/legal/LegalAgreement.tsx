// Legal agreement footer, ported from Exact's kit LegalAgreement
// (packages/disposabl-kit/legal/index.contract:42-50) with copy from
// apps/apps/strings/en.json (legal.agreement / legal.privacy / legal.terms
// / landing.and). S2's real legal docs are /legal/privacy and
// /legal/terms-of-use, matching the kit links.

import { Link } from 'one'
import { TOKENS } from '../../lib/tokens'

const containerStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 4,
  marginTop: 4,
} satisfies One.CSSProperties

const textStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const linksStyle = {
  display: 'flex',
  flexDirection: 'row',
  flexWrap: 'wrap',
  justifyContent: 'center',
  alignItems: 'center',
  gap: 4,
} satisfies One.CSSProperties

const linkStyle = {
  color: TOKENS.ink,
  fontSize: 13,
  fontWeight: 600,
  lineHeight: '19px',
} satisfies One.CSSProperties

export function LegalAgreement() {
  return (
    <div data-testid="sign-in-legal" style={containerStyle}>
      <p style={textStyle}>By continuing, you agree to our</p>
      <div style={linksStyle}>
        <Link href="/legal/privacy" style={linkStyle}>
          Privacy Policy
        </Link>
        <span style={textStyle}>and</span>
        <Link href="/legal/terms-of-use" style={linkStyle}>
          Terms of Use
        </Link>
      </div>
    </div>
  )
}
