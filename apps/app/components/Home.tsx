import './Home.css'
import { useState } from 'react'
import { useAppUpdates } from '../hooks/useAppUpdates'
import PingSection from './Ping'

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

export default function Home() {
  const [count, setCount] = useState(0)
  const { available, updating, applyUpdate } = useAppUpdates()

  return (
    <main style={pageStyle}>
      <h1 style={{ margin: '0 0 16px', fontSize: 34, lineHeight: '41px' }}>{title}</h1>
      <button type="button" style={buttonStyle} onClick={() => setCount((current) => current + 1)}>
        Count {count}
      </button>
      <PingSection />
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
