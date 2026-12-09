// MCP consent form, ported from Exact's ConsentForm
// (apps/apps/app.contract:1688-1716) and mcp.* strings (hardcoded English
// from apps/apps/strings/en.json mcp.*). The route passes a stub status
// until the consent loader is wired (WIRING in routes/consent.tsx).

import { useState } from 'react'
import { DisposablLoader } from '../brand/DisposablLoader'
import { pulse } from '../../lib/prefsStorage'
import { RADII, TOKENS } from '../../lib/tokens'

export type ConsentStatus = 'loading' | 'failed' | 'ready' | 'expired'

const PAGE_TITLE = 'Connect to Disposabl Exact'

const rootStyle = {
  width: '100%',
  maxWidth: '26rem',
  marginLeft: 'auto',
  marginRight: 'auto',
  boxSizing: 'border-box',
  paddingLeft: 20,
  paddingRight: 20,
  paddingTop: 48,
  paddingBottom: 'calc(48px + env(safe-area-inset-bottom, 0px))',
  color: TOKENS.ink,
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 22,
  fontWeight: 700,
  lineHeight: '28px',
  letterSpacing: '-0.02em',
  textAlign: 'center',
  margin: 0,
} satisfies One.CSSProperties

const bodyStyle = {
  color: TOKENS.muted,
  fontSize: 14,
  lineHeight: '21px',
  textAlign: 'center',
  marginTop: 10,
  marginBottom: 0,
} satisfies One.CSSProperties

const primaryButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 40,
  paddingLeft: 18,
  paddingRight: 18,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.ink}`,
  backgroundColor: TOKENS.ink,
  color: TOKENS.paper,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

const outlinedButtonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minHeight: 40,
  paddingLeft: 18,
  paddingRight: 18,
  borderRadius: RADII.control,
  border: `1px solid ${TOKENS.line}`,
  backgroundColor: TOKENS.surface,
  color: TOKENS.ink,
  fontSize: 14,
  fontWeight: 600,
  cursor: 'pointer',
} satisfies One.CSSProperties

function scopeLabel(scope: string): string {
  if (scope === 'read') return 'Read app data'
  if (scope === 'write') return 'Change app data and run actions'
  return scope
}

export function ConsentForm({
  status,
  clientName,
  scopes,
  compareCode,
  destination,
  onDecide,
}: {
  status: ConsentStatus
  clientName?: string
  scopes?: string[]
  compareCode?: string
  destination?: string
  onDecide?: (decision: 'allow' | 'deny') => void
}) {
  const [decided, setDecided] = useState<null | 'allow' | 'deny'>(null)

  const decide = (decision: 'allow' | 'deny') => {
    setDecided(decision)
    pulse(decision === 'allow' ? 'success' : 'warning')
    onDecide?.(decision)
  }

  const heading =
    status === 'ready' && clientName ? `${clientName} requests access` : PAGE_TITLE

  return (
    <section data-testid="consent-form" style={rootStyle}>
      <h1 style={titleStyle}>{heading}</h1>

      {status === 'loading' ? (
        <div
          role="status"
          aria-label="Loading consent request"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            paddingTop: 48,
            paddingBottom: 48,
          }}
        >
          <DisposablLoader />
        </div>
      ) : status === 'expired' ? (
        <p data-testid="consent-expired" role="alert" style={bodyStyle}>
          This request is no longer available. Start a new connection from your MCP client.
        </p>
      ) : status === 'failed' ? (
        <p role="alert" style={{ ...bodyStyle, color: TOKENS.dangerText }}>
          Could not complete the connection request. Reload the page and try again.
        </p>
      ) : decided ? (
        <p role="status" style={bodyStyle}>
          {decided === 'allow'
            ? 'Access allowed. You can return to your terminal.'
            : 'Access denied. You can return to your terminal.'}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginTop: 20 }}>
          {clientName ? (
            <p style={{ ...bodyStyle, marginTop: 0 }}>
              {`${clientName} requests access. The client provides this name.`}
            </p>
          ) : null}
          {scopes && scopes.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                boxSizing: 'border-box',
                paddingTop: 10,
                paddingBottom: 10,
                paddingLeft: 14,
                paddingRight: 14,
                borderRadius: 12,
                border: `1px solid ${TOKENS.line}`,
                backgroundColor: TOKENS.surface,
              }}
            >
              {scopes.map((scope) => (
                <span key={scope} style={{ fontSize: 13.5, lineHeight: '20px', color: TOKENS.ink }}>
                  {scopeLabel(scope)}
                </span>
              ))}
            </div>
          ) : null}
          {compareCode ? (
            <p style={bodyStyle}>
              {'Approve only if this matches the code in your terminal: '}
              <span style={{ fontFamily: 'monospace', fontWeight: 700, color: TOKENS.ink }}>
                {compareCode}
              </span>
            </p>
          ) : destination ? (
            <p style={bodyStyle}>{`Return to ${destination}`}</p>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'row', justifyContent: 'center', gap: 8 }}>
            <button type="button" onClick={() => decide('deny')} style={outlinedButtonStyle}>
              Deny
            </button>
            <button type="button" onClick={() => decide('allow')} style={primaryButtonStyle}>
              Allow
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
