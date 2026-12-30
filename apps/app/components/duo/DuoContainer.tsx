import { cn } from '@disposabl/kit/client/ui/utils'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { readStorage, writeStorage } from '../../lib/native'
import {
  clampSplitPercent,
  computeDraggedSplitPercent,
  DEFAULT_SPLIT_PCT,
  MAX_SPLIT_PCT,
  MIN_SPLIT_PCT,
} from './splitMath'
import type { DuoLayoutState } from './useDuoLayout'

const SPLIT_PCT_KEY = 'disposabl.split.leftPct'

const PANE = 'flex min-h-0 flex-col overflow-hidden'
const FIXED =
  'h-[calc(100dvh-54px-env(safe-area-inset-top,0px))] max-h-[calc(100dvh-54px-env(safe-area-inset-top,0px))] flex-none'
const DIVIDER =
  "relative w-px shrink-0 cursor-col-resize touch-none bg-border after:absolute after:inset-y-0 after:-inset-x-1 after:z-10 after:content-[''] hover:bg-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"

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
  const [leftPct, setLeftPct] = useState(() => {
    const raw = readStorage(SPLIT_PCT_KEY)
    const n = raw !== null ? Number(raw) : NaN
    return Number.isFinite(n) && n > 0 ? clampSplitPercent(n) : DEFAULT_SPLIT_PCT
  })
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const origin = useRef<{ x: number; pct: number; width: number } | null>(null)

  useEffect(() => {
    if (!dragging || typeof window === 'undefined') return
    const onMove = (e: Event) => {
      const o = origin.current
      const x = (e as PointerEvent).clientX
      if (o && typeof x === 'number') {
        setLeftPct(computeDraggedSplitPercent(o.pct, x - o.x, o.width))
      }
    }
    const onUp = () => {
      setDragging(false)
      origin.current = null
    }
    const evts = [
      ['pointermove', onMove],
      ['pointerup', onUp],
      ['pointercancel', onUp],
    ] as const
    evts.forEach(([t, fn]) => window.addEventListener(t, fn))
    return () => evts.forEach(([t, fn]) => window.removeEventListener(t, fn))
  }, [dragging])

  useEffect(() => {
    if (!dragging) writeStorage(SPLIT_PCT_KEY, String(leftPct))
  }, [dragging, leftPct])

  if (!layout.isSplit)
    return (
      <div className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col', fullHeight && 'h-full')}>
        {primary}
      </div>
    )

  const stage = cn(
    'relative flex min-h-0 min-w-0 overflow-hidden',
    fullHeight ? 'h-full flex-1' : FIXED,
  )
  const gap = layout.hingeGapPx > 4 ? 'bg-transparent' : 'bg-border'

  if (layout.posture === 'duo-tabletop')
    return (
      <div className={cn(stage, 'flex-col')}>
        <div className={PANE} style={{ height: layout.topHeightPx ?? '48%' }}>
          {secondary}
        </div>
        <div
          aria-hidden="true"
          className={cn('shrink-0', gap)}
          style={{ height: Math.max(1, layout.hingeGapPx) }}
        />
        <div className={cn(PANE, 'flex-1')}>{primary}</div>
      </div>
    )

  const bookW = layout.posture === 'duo-book' && layout.leftWidthPx ? layout.leftWidthPx : null
  return (
    <div ref={stageRef} className={cn(stage, 'flex-row', dragging && 'select-none')}>
      <div
        className={cn(
          PANE,
          'shrink-0',
          !bookW && 'min-w-[280px] max-w-[55%]',
          dragging && 'pointer-events-none',
        )}
        style={{ width: bookW ?? `${leftPct}%` }}
      >
        {primary}
      </div>
      {layout.posture === 'duo-book' || layout.hingeGapPx > 4 ? (
        <div
          aria-hidden="true"
          className={cn('pointer-events-none relative shrink-0', gap)}
          style={{ width: layout.hingeGapPx > 4 ? layout.hingeGapPx : 1 }}
        />
      ) : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize split panes"
          aria-valuemin={MIN_SPLIT_PCT}
          aria-valuemax={MAX_SPLIT_PCT}
          aria-valuenow={leftPct}
          aria-valuetext={`${leftPct}% chat, ${100 - leftPct}% preview`}
          tabIndex={0}
          data-dragging={dragging ? 'true' : undefined}
          className={cn(DIVIDER, dragging && 'bg-input')}
          onPointerDown={(e) => {
            try {
              e.currentTarget.setPointerCapture?.(e.pointerId)
            } catch {
              /* ignore unsupported pointer capture */
            }
            const width =
              stageRef.current?.getBoundingClientRect().width ||
              (typeof window !== 'undefined' ? window.innerWidth : 1200)
            origin.current = { x: e.clientX, pct: leftPct, width }
            setDragging(true)
          }}
          onDoubleClick={() => setLeftPct(DEFAULT_SPLIT_PCT)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            setLeftPct((pct) => clampSplitPercent(pct + (e.key === 'ArrowLeft' ? -2 : 2)))
          }}
        />
      )}
      <div className={cn(PANE, 'min-w-0 flex-1', dragging && 'pointer-events-none')}>
        {secondary}
      </div>
    </div>
  )
}
