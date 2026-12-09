// Shared dead-simple placeholder screen for S1 routing-skeleton routes:
// a centered <section> (Shell already provides the <main> landmark and
// header frame) with an <h1>, one short <p>, and an optional testId.
// Later slices replace each route file's contents without routing surgery.

import { CONTENT_WIDTHS, TOKENS } from '../lib/tokens'

const titleStyle = {
  fontSize: 32,
  fontWeight: 650,
  lineHeight: '40px',
  margin: 0,
} satisfies One.CSSProperties

const bodyStyle = {
  color: TOKENS.muted,
  fontSize: 15,
  lineHeight: '22px',
  marginTop: 12,
  marginBottom: 0,
} satisfies One.CSSProperties

export function PlaceholderScreen({
  title,
  body,
  testId,
  maxWidth = CONTENT_WIDTHS.detail,
  centered = false,
}: {
  title: string
  body?: string
  testId?: string
  maxWidth?: string
  centered?: boolean
}) {
  return (
    <section
      data-testid={testId}
      style={{
        width: '100%',
        maxWidth,
        marginLeft: 'auto',
        marginRight: 'auto',
        boxSizing: 'border-box',
        paddingLeft: 24,
        paddingRight: 24,
        paddingTop: 48,
        paddingBottom: 'calc(48px + env(safe-area-inset-bottom, 0px))',
        color: TOKENS.ink,
        textAlign: centered ? 'center' : 'start',
      }}
    >
      <h1 style={titleStyle}>{title}</h1>
      {body ? <p style={bodyStyle}>{body}</p> : null}
    </section>
  )
}
