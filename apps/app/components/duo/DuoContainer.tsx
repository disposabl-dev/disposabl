import { useEffect, useRef, useState, type ReactNode } from 'react'
import { readStorage, writeStorage } from '../../lib/native'
import type { DuoLayoutState } from './useDuoLayout'

const SPLIT_WIDTH_KEY = 'disposabl.split.leftWidth'
const DEFAULT_LEFT_WIDTH = 400
const MIN_LEFT_WIDTH = 320
const MAX_LEFT_WIDTH = 620

function readSavedSplitWidth(): number {
  const raw = readStorage(SPLIT_WIDTH_KEY)
  const parsed = raw ? Number(raw) : NaN
  if (!Number.isFinite(parsed)) return DEFAULT_LEFT_WIDTH
  return Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, Math.round(parsed)))
}

/**
 * Hinge-aware iPhone Duo & Desktop Split Container.
 * - Single posture: renders primary in natural flow.
 * - iPhone Duo Book (unfolded 951x669 or active vertical division) & Wide Split:
 *   Primary workspace on left pane, Live App Preview & Store-Safe Inspector on right pane,
 *   respecting the exact physical hinge width so zero interactive pixels straddle the fold.
 * - Desktop split: includes a draggable divider persisting pane width across sessions.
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
  const [desktopLeftWidth, setDesktopLeftWidth] = useState<number>(readSavedSplitWidth)
  const [dragging, setDragging] = useState(false)
  const dragStartRef = useRef<{ x: number; width: number } | null>(null)

  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return
    const onMove = (event: Event) => {
      const origin = dragStartRef.current
      if (!origin) return
      const clientX = (event as PointerEvent).clientX
      if (typeof clientX !== 'number') return
      const next = Math.max(
        MIN_LEFT_WIDTH,
        Math.min(MAX_LEFT_WIDTH, Math.round(origin.width + (clientX - origin.x))),
      )
      setDesktopLeftWidth(next)
    }
    const onUp = () => {
      setDragging(false)
      dragStartRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [dragging])

  useEffect(() => {
    if (!dragging) {
      writeStorage(SPLIT_WIDTH_KEY, String(desktopLeftWidth))
    }
  }, [desktopLeftWidth, dragging])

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

  const isPhysicalHinge = layout.posture === 'duo-book' || layout.hingeGapPx > 4
  const leftStyle =
    layout.posture === 'duo-book' && layout.leftWidthPx
      ? { width: layout.leftWidthPx, flexShrink: 0 }
      : {
          width: desktopLeftWidth,
          minWidth: MIN_LEFT_WIDTH,
          maxWidth: '55%',
          flexShrink: 0,
        }

  return (
    <div
      className="ds-stage"
      style={{
        flexDirection: 'row',
        ...stageHeight,
        overflow: 'hidden',
        userSelect: dragging ? 'none' : undefined,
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

      {isPhysicalHinge ? (
        <div
          aria-hidden="true"
          style={{
            width: layout.hingeGapPx > 4 ? layout.hingeGapPx : 1,
            backgroundColor: layout.hingeGapPx > 4 ? 'transparent' : 'var(--ds-border)',
            position: 'relative',
            flexShrink: 0,
            pointerEvents: 'none',
          }}
        />
      ) : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize split panes"
          aria-valuemin={MIN_LEFT_WIDTH}
          aria-valuemax={MAX_LEFT_WIDTH}
          aria-valuenow={desktopLeftWidth}
          tabIndex={0}
          className={`ds-split-divider${dragging ? ' is-dragging' : ''}`}
          onPointerDown={(event) => {
            dragStartRef.current = { x: event.clientX, width: desktopLeftWidth }
            setDragging(true)
          }}
          onDoubleClick={() => setDesktopLeftWidth(DEFAULT_LEFT_WIDTH)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault()
              setDesktopLeftWidth((w) => Math.max(MIN_LEFT_WIDTH, w - 24))
            } else if (event.key === 'ArrowRight') {
              event.preventDefault()
              setDesktopLeftWidth((w) => Math.min(MAX_LEFT_WIDTH, w + 24))
            }
          }}
        />
      )}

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
