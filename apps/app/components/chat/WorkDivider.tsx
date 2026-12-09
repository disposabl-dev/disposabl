// "Working for Xs" indicator, ported from Exact's work divider and the
// deleted sandboxer WorkDivider: ticks once per second next to a native
// one/ui Spinner while a reply is being generated. The visible label is
// aria-live="off" (it must not announce every second); a visually hidden
// role="status" announces "Working" once.

import { useEffect, useState } from 'react'
import * as UI from 'one/ui'
import { TOKENS } from '../../lib/tokens'

const rowStyle = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: 8,
  paddingLeft: 16,
  paddingRight: 16,
  paddingTop: 8,
  paddingBottom: 8,
} satisfies One.CSSProperties

const labelStyle = {
  color: TOKENS.muted,
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '16px',
} satisfies One.CSSProperties

const srOnlyStyle = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} satisfies One.CSSProperties

function formatElapsed(totalSeconds: number): string {
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m ${seconds}s`
}

export function WorkDivider({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000))

  return (
    <div style={rowStyle}>
      <UI.Spinner aria-label="Working" />
      <span aria-live="off" style={labelStyle}>
        Working for {formatElapsed(elapsed)}
      </span>
      <span role="status" style={srOnlyStyle}>
        Working
      </span>
    </div>
  )
}
