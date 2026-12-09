import { useEffect, useState } from 'react'
import { Spinner } from 'one/ui'
import { formatElapsed } from '../lib/formatElapsed'

export { formatElapsed }

const labelStyle = {
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '16px',
  whiteSpace: 'nowrap',
  color: 'light-dark(oklch(0.556 0 0), oklch(0.708 0 0))',
} satisfies One.CSSProperties

const lineStyle = {
  height: 1,
  width: '100%',
  backgroundColor: 'light-dark(oklch(0.922 0 0), oklch(1 0 0 / 10%))',
} satisfies One.CSSProperties

/**
 * "Working for Xs" / "Worked for Xs" divider, ported from sandboxer's
 * WorkDivider (components/disposabl-loader.tsx), rendered directly above
 * the assistant response it belongs to: label on top, divider line below
 * the label. While generating (`finishedAt` unset) the label ticks every
 * second next to a spinner; once finished it freezes as "Worked for …"
 * and the spinner goes away. The sandboxer SVG arc loader is replaced by
 * one/ui's Spinner (same component, native + web).
 */
export function WorkDivider({
  startedAt,
  finishedAt,
}: {
  startedAt: number
  finishedAt?: number
}) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (finishedAt !== undefined) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [finishedAt])

  const elapsed = Math.max(0, Math.floor(((finishedAt ?? now) - startedAt) / 1000))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {finishedAt === undefined ? <Spinner aria-label="Working" /> : null}
        {/* Ticking label must not live-announce every second. */}
        <span aria-live="off" style={labelStyle}>
          {finishedAt === undefined ? 'Working' : 'Worked'} for {formatElapsed(elapsed)}
        </span>
        {finishedAt === undefined ? (
          <span
            role="status"
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              clip: 'rect(0 0 0 0)',
              whiteSpace: 'nowrap',
            }}
          >
            Working
          </span>
        ) : null}
      </div>
      <div aria-hidden="true" style={lineStyle} />
    </div>
  )
}
