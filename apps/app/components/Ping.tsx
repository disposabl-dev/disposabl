import { ConvexProvider, useConvex, useConvexConnectionState } from 'convex/react'
import type { ConvexReactClient } from 'convex/react'
import { useEffect, useState } from 'react'
import { disposeConvexReactClient, getConvexHost, getConvexReactClient, pingRef } from '../lib/convex'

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
  marginTop: 12,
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

function PingControls() {
  const convex = useConvex()
  const connection = useConvexConnectionState()
  const [pinging, setPinging] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')

  async function handlePing() {
    if (pinging) return
    setPinging(true)
    setResult('')
    setError('')
    try {
      const pong = await Promise.race([
        convex.query(pingRef, {}),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timed out waiting for Convex')), 10000),
        ),
      ])
      setResult(pong)
    } catch (err) {
      setError(`Ping failed: ${err instanceof Error ? err.message : 'unknown error'}`)
    } finally {
      setPinging(false)
    }
  }

  return (
    <>
      <button
        type="button"
        style={buttonStyle}
        disabled={pinging}
        onClick={() => void handlePing()}
      >
        {pinging ? 'Pinging…' : 'Ping'}
      </button>
      {result ? (
        <div role="status" aria-live="polite" style={toastStyle}>
          {result}
        </div>
      ) : null}
      {error ? (
        <div role="status" aria-live="polite" style={errorToastStyle}>
          {error}
        </div>
      ) : null}
      <p style={captionStyle}>
        Convex: {getConvexHost()} ({connection.isWebSocketConnected ? 'connected' : 'connecting…'})
      </p>
    </>
  )
}

export default function PingSection() {
  const [client, setClient] = useState<ConvexReactClient | undefined>(undefined)
  const [clientError, setClientError] = useState('')

  useEffect(() => {
    let created: ConvexReactClient | undefined
    try {
      created = getConvexReactClient()
      setClient(created)
    } catch (err) {
      setClientError(err instanceof Error ? err.message : 'unknown error')
    }
    return () => {
      if (created) disposeConvexReactClient(created)
    }
  }, [])

  if (clientError) {
    return (
      <>
        <button type="button" style={buttonStyle} disabled>
          Ping
        </button>
        <div role="status" aria-live="polite" style={errorToastStyle}>
          Convex client unavailable: {clientError}
        </div>
        <p style={captionStyle}>Convex: {getConvexHost()}</p>
      </>
    )
  }

  if (!client) {
    return (
      <>
        <button type="button" style={buttonStyle} disabled>
          Ping
        </button>
        <p style={captionStyle}>Convex: {getConvexHost()} (connecting…)</p>
      </>
    )
  }

  return (
    <ConvexProvider client={client}>
      <PingControls />
    </ConvexProvider>
  )
}
