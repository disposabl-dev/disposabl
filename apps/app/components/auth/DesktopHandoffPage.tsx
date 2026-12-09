// Desktop handoff page, ported from Exact's DesktopHandoffPage
// (apps/apps/welcome.contract) without its brand/language header row
// (Shell already provides the header frame). Pure presentation:
//
// - signed-out (default): renders `children` (the AuthSheetContent).
// - signed-in (`signedIn`): Approve / switch-account card.
// - approved: green-check done state.
//
// Copy is hardcoded English from apps/apps/strings/en.json (auth.desktop*).

import type { ReactNode } from 'react'
import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'
import { DisposablMark } from '../brand/DisposablMark'

export interface DesktopHandoffPageProps {
  approveBusy?: boolean
  approved?: boolean
  /** Signed-in approve state; defaults to signed-out (children). */
  signedIn?: boolean
  accountName?: string
  error?: string
  onApprove: () => void
  onSwitchAccount: () => void
  children?: ReactNode
}

const outerStyle = {
  width: '100%',
  display: 'flex',
  justifyContent: 'center',
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 20,
  paddingBottom: 'calc(40px + env(safe-area-inset-bottom, 0px))',
  boxSizing: 'border-box',
} satisfies One.CSSProperties

const cardStyle = {
  width: '100%',
  maxWidth: '25rem',
  padding: 24,
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 14,
  borderRadius: 18,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  alignSelf: 'flex-start',
} satisfies One.CSSProperties

const centeredColumnStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 10,
  paddingTop: 8,
  paddingBottom: 8,
} satisfies One.CSSProperties

const checkStyle = {
  color: TOKENS.publish,
  fontSize: 40,
  fontWeight: 700,
  lineHeight: '44px',
} satisfies One.CSSProperties

const doneTitleStyle = {
  color: TOKENS.ink,
  fontSize: 22,
  fontWeight: 700,
  lineHeight: '28px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const bodyStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const approveButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  minHeight: 46,
  boxSizing: 'border-box',
  border: 0,
  borderRadius: 12,
  backgroundColor: TOKENS.primaryCtaBg,
  color: TOKENS.primaryCtaText,
  fontFamily: 'inherit',
  fontSize: 16,
  fontWeight: 600,
  lineHeight: '22px',
  cursor: 'pointer',
} satisfies One.CSSProperties

const disabledApproveButtonStyle = {
  ...approveButtonStyle,
  backgroundColor: TOKENS.lineSubtle,
  color: TOKENS.muted,
  cursor: 'default',
} satisfies One.CSSProperties

const switchButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  minHeight: 42,
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: 'transparent',
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const errorStyle = {
  color: TOKENS.dangerText,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

export function DesktopHandoffPage({
  approveBusy = false,
  approved = false,
  signedIn = false,
  accountName = '',
  error = '',
  onApprove,
  onSwitchAccount,
  children,
}: DesktopHandoffPageProps) {
  return (
    <section data-testid="desktop-handoff-page" style={outerStyle}>
      <div data-testid="desktop-handoff-card" style={cardStyle}>
        {approved ? (
          <div data-testid="desktop-handoff-done" style={centeredColumnStyle}>
            <span aria-hidden="true" style={checkStyle}>
              ✓
            </span>
            <h1 style={doneTitleStyle}>You’re signed in on Desktop</h1>
            <p style={bodyStyle}>You can close this tab and return to Disposabl.</p>
          </div>
        ) : signedIn ? (
          <>
            <div style={centeredColumnStyle}>
              <DisposablMark size={34} />
              <h1 style={doneTitleStyle}>Continue to Disposabl Desktop</h1>
              <p style={bodyStyle}>
                {accountName !== ''
                  ? `Signed in as ${accountName}`
                  : 'Approve this sign-in request to return to the desktop app.'}
              </p>
            </div>
            <button
              type="button"
              data-testid="desktop-approve-button"
              disabled={approveBusy}
              style={approveBusy ? disabledApproveButtonStyle : approveButtonStyle}
              onClick={() => {
                pulse('impact-light')
                onApprove()
              }}
            >
              Continue to Desktop
            </button>
            <button
              type="button"
              data-testid="desktop-switch-account"
              disabled={approveBusy}
              style={switchButtonStyle}
              onClick={onSwitchAccount}
            >
              Use a different account
            </button>
            {error !== '' ? (
              <p role="alert" data-testid="desktop-approve-error" style={errorStyle}>
                {error}
              </p>
            ) : null}
          </>
        ) : (
          children
        )}
      </div>
    </section>
  )
}
