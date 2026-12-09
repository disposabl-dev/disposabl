// Placeholder landing screen. The previous sandboxer-chat frontend was
// removed; the Exact frontend is being ported screen by screen (see
// docs/port-plan.md once the inventory subagents report). Tokens below are
// Exact's welcome-screen paper/ink pair (apps/apps/welcome.contract):
// light-dark(#f8f5ef, #101a32) ground, inverted ink on top.

const pageStyle = {
  colorScheme: 'light dark',
  color: 'light-dark(#101a32, #f8f5ef)',
  backgroundColor: 'light-dark(#f8f5ef, #101a32)',
  boxSizing: 'border-box',
  fontFamily: 'system-ui',
  minHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
  paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
  paddingLeft: 24,
  paddingRight: 24,
  textAlign: 'center',
} satisfies One.CSSProperties

const titleStyle = {
  fontSize: 28,
  fontWeight: 600,
  lineHeight: '36px',
  margin: 0,
} satisfies One.CSSProperties

const bodyStyle = {
  fontSize: 15,
  lineHeight: '22px',
  marginTop: 8,
  marginBottom: 0,
} satisfies One.CSSProperties

export default function Index() {
  return (
    <main style={pageStyle}>
      <h1 style={titleStyle}>Disposabl</h1>
      <p style={bodyStyle}>Make your own software.</p>
    </main>
  )
}
