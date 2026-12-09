// Floating "open devices" pill above the composer, ported from Exact's
// DevicesOpenBar (workspace.contract): rendered only when the thread has
// live devices; tapping pulses and asks the caller to open the devices
// panel (S8 split panel owns the actual presentation).
//
// Platform fork: Android gets the solid tonal surface with no border
// (Exact androidSolid); every other platform gets the frosted surface +
// line border. `process.env.ONE_PLATFORM` is fixed at build time
// (.one/docs/native.md:6), so this branch is eliminated per target — no
// caller prop needed.

import { pulse } from '../../lib/prefsStorage'
import { TOKENS } from '../../lib/tokens'

const IS_ANDROID = process.env.ONE_PLATFORM === 'android'

export function DevicesOpenBar({
  count = 0,
  onOpen,
}: {
  count?: number
  onOpen?: () => void
}) {
  if (!count) return null

  const label = count === 1 ? 'Open device' : `Open devices (${count})`

  return (
    <button
      type="button"
      aria-label={label}
      data-testid="devices-open-bar"
      onClick={() => {
        pulse('selection')
        onOpen?.()
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        minHeight: 36,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 6,
        paddingBottom: 6,
        borderRadius: 999,
        ...(IS_ANDROID
          ? { backgroundColor: TOKENS.androidSolid, color: TOKENS.ink }
          : {
              backgroundColor: TOKENS.surface,
              color: TOKENS.ink,
              border: `1px solid ${TOKENS.line}`,
            }),
        fontFamily: 'inherit',
        fontSize: 13,
        fontWeight: 600,
        lineHeight: '18px',
        cursor: 'pointer',
      } satisfies One.CSSProperties}
    >
      <span aria-hidden="true">▣</span>
      {label}
    </button>
  )
}
