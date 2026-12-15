import type { ReactNode } from 'react'
import type { DuoLayoutState } from './useDuoLayout'

/**
 * Hinge-aware Duo & Desktop Split Container.
 * - Single posture: renders primary seamlessly in document flow (so Web scrolling stays native).
 * - Wide Desktop Split / iPhone Duo Book: Chat on left, App Detail + Live Preview on right,
 *   separated by a whisper-quiet 1px seam (or physical hinge gap) with a live status dot.
 * - Tabletop: Live Preview on top screen, Chat on lower thumb screen.
 */
export function DuoContainer({
  layout,
  primary,
  secondary,
}: {
  layout: DuoLayoutState
  primary: ReactNode
  secondary: ReactNode
}) {
  if (!layout.isSplit) {
    return <div className="ds-stage">{primary}</div>
  }

  if (layout.posture === 'duo-tabletop') {
    return (
      <div
        className="ds-stage"
        style={{
          flexDirection: 'column',
          height: 'calc(100vh - 54px)',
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
            backgroundColor: 'var(--ds-border)',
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
      : { width: '38%', minWidth: 340, maxWidth: 480, flexShrink: 0 }

  return (
    <div
      className="ds-stage"
      style={{
        flexDirection: 'row',
        height: 'calc(100vh - 54px)',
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

      {/* Whisper-quiet 1px seam or physical hinge space */}
      <div
        aria-hidden="true"
        style={{
          width: Math.max(1, layout.hingeGapPx),
          backgroundColor: layout.hingeGapPx > 4 ? 'transparent' : 'var(--ds-border)',
          position: 'relative',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <span
          style={{
            width: 5,
            height: 5,
            borderRadius: 999,
            backgroundColor: 'var(--ds-emerald)',
            opacity: 0.7,
          }}
        />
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
