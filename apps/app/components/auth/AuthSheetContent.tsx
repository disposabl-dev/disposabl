// Auth sheet content, ported from Exact's AuthSheetContent
// (apps/apps/welcome.contract) with hardcoded English copy from
// apps/apps/strings/en.json (auth.*). Pure presentation: all state lives
// in the caller (routes/sign-in.tsx stub for now; real Convex auth wiring
// lands in a later slice). `dark` (for the brand mark variant) is derived
// internally from the active color scheme.
//
// `authError` accepts either an Exact error code (mapped via
// lib/authForm.authErrorText) or free-form copy to display verbatim (the
// current stub passes plain English).

import { useUserScheme } from 'one'
import * as UI from 'one/ui'
import {
  MIN_PASSWORD_LENGTH,
  authErrorText,
  authSubmitLabel,
  canSubmit,
  isAuthErrorCode,
} from '../../lib/authForm'
import { TOKENS } from '../../lib/tokens'
import { DisposablMark } from '../brand/DisposablMark'
import { LegalAgreement } from '../legal/LegalAgreement'

export interface AuthSheetContentProps {
  title: string
  subtitle: string
  creating: boolean
  authReady: boolean
  authBusy: boolean
  authError: string
  googleAvailable: boolean
  googlePending: boolean
  username: string
  password: string
  onEditUsername: (value: string) => void
  onEditPassword: (value: string) => void
  onSubmitPassword: () => void
  onSubmitGoogle: () => void
  onCancelGoogle?: () => void
  onToggleCreate: () => void
}

const containerStyle = {
  width: '100%',
  maxWidth: '24rem',
  marginLeft: 'auto',
  marginRight: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  alignItems: 'stretch',
} satisfies One.CSSProperties

const brandColumnStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
  paddingBottom: 4,
} satisfies One.CSSProperties

const titleStyle = {
  color: TOKENS.ink,
  fontSize: 22,
  fontWeight: 700,
  lineHeight: '28px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const subtitleStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const googleButtonStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  width: '100%',
  minHeight: 44,
  paddingLeft: 14,
  paddingRight: 14,
  paddingTop: 8,
  paddingBottom: 8,
  boxSizing: 'border-box',
  borderRadius: 12,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const dividerRowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 10,
  width: '100%',
} satisfies One.CSSProperties

const dividerLineStyle = {
  flex: 1,
  height: 1,
  backgroundColor: TOKENS.line,
} satisfies One.CSSProperties

const dividerTextStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
} satisfies One.CSSProperties

const fieldsStyle = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  width: '100%',
} satisfies One.CSSProperties

const labelStyle = {
  color: TOKENS.ink,
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '16px',
} satisfies One.CSSProperties

const inputStyle = {
  width: '100%',
  minHeight: 44,
  boxSizing: 'border-box',
  paddingLeft: 12,
  paddingRight: 12,
  paddingTop: 10,
  paddingBottom: 10,
  borderRadius: 10,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.paper,
  color: TOKENS.ink,
  fontSize: 15,
  lineHeight: '20px',
} satisfies One.CSSProperties

const hintStyle = {
  color: TOKENS.muted,
  fontSize: 13,
  lineHeight: '19px',
  margin: 0,
} satisfies One.CSSProperties

function primaryButtonStyle(enabled: boolean): One.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    minHeight: 46,
    boxSizing: 'border-box',
    border: 0,
    borderRadius: 12,
    backgroundColor: enabled ? TOKENS.primaryCtaBg : TOKENS.lineSubtle,
    color: enabled ? TOKENS.primaryCtaText : TOKENS.muted,
    fontFamily: 'inherit',
    fontSize: 16,
    fontWeight: 600,
    lineHeight: '22px',
    cursor: enabled ? 'pointer' : 'default',
  }
}

const toggleButtonStyle = {
  alignSelf: 'center',
  paddingLeft: 10,
  paddingRight: 10,
  paddingTop: 6,
  paddingBottom: 6,
  backgroundColor: 'transparent',
  border: 0,
  color: TOKENS.ink,
  fontFamily: 'inherit',
  fontSize: 13,
  lineHeight: '19px',
  textDecoration: 'underline',
  cursor: 'pointer',
} satisfies One.CSSProperties

const errorStyle = {
  color: TOKENS.dangerText,
  fontSize: 13,
  lineHeight: '19px',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const loadingStyle = {
  width: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  paddingTop: 28,
  paddingBottom: 28,
} satisfies One.CSSProperties

export function AuthSheetContent({
  title,
  subtitle,
  creating,
  authReady,
  authBusy,
  authError,
  googleAvailable,
  googlePending,
  username,
  password,
  onEditUsername,
  onEditPassword,
  onSubmitPassword,
  onSubmitGoogle,
  onCancelGoogle,
  onToggleCreate,
}: AuthSheetContentProps) {
  const { value: scheme } = useUserScheme()
  const dark = scheme === 'dark'

  const submitEnabled = canSubmit({ username, password, authReady, busy: authBusy, creating })
  const errorLabel =
    authError === '' ? '' : isAuthErrorCode(authError) ? authErrorText(authError) : authError

  return (
    <div data-testid="auth-sheet-content" style={containerStyle}>
      <div style={brandColumnStyle}>
        <DisposablMark dark={dark} size={34} />
        <h1 data-testid="auth-sheet-title" style={titleStyle}>
          {title}
        </h1>
        {subtitle !== '' ? (
          <p data-testid="auth-sheet-subtitle" style={subtitleStyle}>
            {subtitle}
          </p>
        ) : null}
      </div>

      {authReady ? (
        <>
          {googleAvailable ? (
            <>
              <button
                type="button"
                data-testid="google-sign-in"
                disabled={!googlePending && authBusy}
                style={googleButtonStyle}
                onClick={() => (googlePending ? onCancelGoogle?.() : onSubmitGoogle())}
              >
                {googlePending ? 'Cancel Google sign-in' : 'Continue with Google'}
              </button>
              <div data-testid="auth-sheet-divider" style={dividerRowStyle}>
                <span style={dividerLineStyle} />
                <span style={dividerTextStyle}>or</span>
                <span style={dividerLineStyle} />
              </div>
            </>
          ) : null}

          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (submitEnabled) onSubmitPassword()
            }}
            style={fieldsStyle}
          >
            <label htmlFor="auth-username" style={labelStyle}>
              Username
            </label>
            <UI.Input
              id="auth-username"
              aria-label="Username"
              data-testid="username"
              value={username}
              onValueChange={onEditUsername}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Username"
              disabled={authBusy}
              style={inputStyle}
            />
            <label htmlFor="auth-password" style={{ ...labelStyle, paddingTop: 2 }}>
              Password
            </label>
            <UI.Input
              id="auth-password"
              aria-label="Password"
              data-testid="password"
              type="password"
              value={password}
              onValueChange={onEditPassword}
              autoComplete={creating ? 'new-password' : 'current-password'}
              placeholder="Password"
              disabled={authBusy}
              style={inputStyle}
            />
            {creating ? (
              <p style={hintStyle}>
                Use at least {MIN_PASSWORD_LENGTH} characters for your password.
              </p>
            ) : null}
            <button
              type="submit"
              data-testid="password-submit"
              disabled={!submitEnabled}
              style={{ ...primaryButtonStyle(submitEnabled), marginTop: 6 }}
            >
              {authSubmitLabel({ creating, busy: authBusy })}
            </button>
          </form>

          <button
            type="button"
            data-testid="toggle-create"
            disabled={authBusy}
            style={toggleButtonStyle}
            onClick={onToggleCreate}
          >
            {creating ? 'Back to sign in' : 'Create an account'}
          </button>
        </>
      ) : (
        <div role="status" aria-label="Loading" style={loadingStyle}>
          <UI.Spinner aria-label="Loading" />
        </div>
      )}

      {errorLabel !== '' ? (
        <p role="alert" data-testid="auth-error" style={errorStyle}>
          {errorLabel}
        </p>
      ) : null}

      <LegalAgreement />
    </div>
  )
}
