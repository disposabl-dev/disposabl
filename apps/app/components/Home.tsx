import './Home.css'
import { useEffect, useState } from 'react'
import { useAppUpdates } from '../hooks/useAppUpdates'
import { getConvexHost, pingConvex } from '../lib/convex'

const title = 'Disposabl'
const pageStyle = {
  colorScheme: 'light dark',
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#fff, #1c1c1e)',
  boxSizing: 'border-box',
  fontFamily: 'system-ui',
  minHeight: '100vh',
  padding: 24,
  paddingTop: 'calc(24px + env(safe-area-inset-top, 0px))',
  paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
} satisfies One.CSSProperties

const buttonStyle = {
  color: 'light-dark(#000, #fff)',
  backgroundColor: 'light-dark(#eee, #3a3a3c)',
  border: 0,
  borderRadius: 12,
  minHeight: 44,
  minWidth: 64,
  padding: '10px 16px',
  fontFamily: 'inherit',
  fontSize: 17,
  fontWeight: 600,
  lineHeight: '24px',
} satisfies One.CSSProperties

const toastStyle = {
  marginTop: 16,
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

const captionStyle = {
  margin: '8px 0 0',
  fontSize: 13,
  lineHeight: '18px',
  opacity: 0.6,
} satisfies One.CSSProperties

export default function Home() {
  const [count, setCount] = useState(0)
  const { available, updating, applyUpdate } = useAppUpdates()
  const [pinging, setPinging] = useState(false)
  const [pingResult, setPingResult] = useState('')
  const [pingError, setPingError] = useState('')
  const [convexHost, setConvexHost] = useState('')

  useEffect(() => {
    setConvexHost(getConvexHost())
  }, [])

  async function handlePing() {
    if (pinging) return
    setPinging(true)
    setPingResult('')
    setPingError('')
    try {
      setPingResult(await pingConvex())
    } catch (error) {
      setPingError(`Ping failed: ${error instanceof Error ? error.message : 'unknown error'}`)
    } finally {
      setPinging(false)
    }
  }

  return (
    <main style={pageStyle}>
      <h1 style={{ margin: '0 0 16px', fontSize: 34, lineHeight: '41px' }}>{title}</h1>
      <button type="button" style={buttonStyle} onClick={() => setCount((current) => current + 1)}>
        Count {count}
      </button>
      <button
        type="button"
        style={{ ...buttonStyle, marginTop: 12 }}
        disabled={pinging}
        onClick={() => void handlePing()}
      >
        {pinging ? 'Pinging…' : 'Ping'}
      </button>
      {pingResult ? (
        <div role="status" aria-live="polite" style={toastStyle}>
          {pingResult}
        </div>
      ) : null}
      {pingError ? (
        <div role="status" aria-live="polite" style={errorToastStyle}>
          {pingError}
        </div>
      ) : null}
      {convexHost ? <p style={captionStyle}>Convex: {convexHost}</p> : null}
      {available ? (
        <button
          type="button"
          style={{ ...buttonStyle, marginTop: 12 }}
          disabled={updating}
          onClick={() => void applyUpdate()}
        >
          {updating ? 'Updating…' : 'Update available — tap to restart'}
        </button>
      ) : null}
    </main>
  )
}
