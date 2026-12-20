import type { ReactNode } from 'react'
import type { DuoLayoutState } from './useDuoLayout'

/**
 * Hinge-aware iPhone Duo & Desktop Split Container.
 * - Single posture: renders primary in natural flow.
 * - iPhone Duo Book (unfolded 951x669 or active vertical division) & Wide Split:
 *   Primary workspace on left pane, Live App Preview & Store-Safe Inspector on right pane,
 *   respecting the exact physical hinge width so zero interactive pixels straddle the fold.
 * - Tabletop / Laptop: Live Preview on upper screen, Chat on lower screen.
 */
export function DuoContainer({
  layout,
  primary,
  secondary,
  fullHeight = false,
}: {
  layout: DuoLayoutState
  primary: ReactNode
  secondary: ReactNode
  fullHeight?: boolean
}) {
  if (!layout.isSplit) {
    return (
      <div
        className="ds-stage"
        style={fullHeight ? { flex: 1, height: '100%', minHeight: 0 } : undefined}
      >
        {primary}
      </div>
    )
  }

  const stageHeight = fullHeight
    ? { flex: 1, height: '100%', minHeight: 0 }
    : {
        flex: '0 0 calc(100vh - 54px - env(safe-area-inset-top, 0px))',
        height: 'calc(100vh - 54px - env(safe-area-inset-top, 0px))',
        maxHeight: 'calc(100vh - 54px - env(safe-area-inset-top, 0px))',
      }

  if (layout.posture === 'duo-tabletop') {
    return (
      <div
        className="ds-stage"
        style={{
          flexDirection: 'column',
          ...stageHeight,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: layout.topHeightPx ?? '48%',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {secondary}
        </div>
        <div
          aria-hidden="true"
          style={{
            height: Math.max(1, layout.hingeGapPx),
            backgroundColor: layout.hingeGapPx > 4 ? 'transparent' : 'var(--ds-border)',
            flexShrink: 0,
          }}
        />
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {primary}
        </div>
      </div>
    )
  }

  const leftStyle =
    layout.posture === 'duo-book' && layout.leftWidthPx
      ? { width: layout.leftWidthPx, flexShrink: 0 }
      : { width: '34%', minWidth: 320, maxWidth: 410, flexShrink: 0 }

  return (
    <div
      className="ds-stage"
      style={{
        flexDirection: 'row',
        ...stageHeight,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          ...leftStyle,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {primary}
      </div>

      {/* Zero-occlusion physical Duo hinge OR razor-thin 1px desktop studio hairline */}
      <div
        aria-hidden="true"
        style={{
          width: layout.hingeGapPx > 4 ? layout.hingeGapPx : 1,
          backgroundColor: layout.hingeGapPx > 4 ? 'transparent' : 'var(--ds-border)',
          position: 'relative',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        {layout.hingeGapPx > 4 ? (
          <span
            style={{
              width: 5,
              height: 5,
              borderRadius: 999,
              backgroundColor: 'var(--ds-border-strong)',
              opacity: 0.7,
            }}
          />
        ) : null}
      </div>

      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {secondary}
      </div>
    </div>
  )
}
