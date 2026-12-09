// Brand loader ported from Exact (apps/apps/brand.contract:11-34):
// a coral-ring spinner with the mark centered inside.
//
// One-native approach: one/ui Spinner (native on iOS/Android, HTML on web)
// in the coral accent, with DisposablMark overlaid in the center.

import { Spinner } from 'one/ui'
import { DisposablMark } from './DisposablMark'

function BrandSpinner({ dark = false, size }: { dark?: boolean; size: number }) {
  const markSize = Math.max(8, Math.round(size * 0.44))
  return (
    <div
      style={
        {
          position: 'relative',
          width: size,
          height: size,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        } satisfies One.CSSProperties
      }
    >
      <Spinner size={size >= 40 ? 'large' : 'regular'} color={dark ? '#ff6b57' : '#d94f3b'} />
      <div
        style={
          {
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          } satisfies One.CSSProperties
        }
      >
        <DisposablMark dark={dark} size={markSize} />
      </div>
    </div>
  )
}

/** Full loader (Exact: 68px ring, 30px mark). */
export function DisposablLoader({ dark = false, size = 68 }: { dark?: boolean; size?: number }) {
  return <BrandSpinner dark={dark} size={size} />
}

/** Inline loader (Exact: 18px ring, 10px mark) for buttons/dividers. */
export function DisposablInlineLoader({
  dark = false,
  size = 18,
}: {
  dark?: boolean
  size?: number
}) {
  return <BrandSpinner dark={dark} size={size} />
}
