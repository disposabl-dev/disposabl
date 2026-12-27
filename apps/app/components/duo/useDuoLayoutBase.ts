import { useWindowValues } from 'one'
import { useMemo, useState, useSyncExternalStore } from 'react'

export type DuoPosture = 'single' | 'wide-split' | 'duo-book' | 'duo-tabletop'
export type DuoLayoutState = {
  posture: DuoPosture
  isSplit: boolean
  isPhysicalDuo: boolean
  canToggleSplit: boolean
  toggleSplit: () => void
  openSplit: () => void
  closeSplit: () => void
  leftWidthPx: number | null
  hingeGapPx: number
  topHeightPx: number | null
  duoBookDockBounds: { left: number; width: number } | null
}
type Rect = { x: number; y: number; width: number; height: number }
type Actions = Pick<DuoLayoutState, 'toggleSplit' | 'openSplit' | 'closeSplit'>
const zero = () => 0

export const useWidthAtLeast = (minWidth: number) => {
  const { width } = useWindowValues()
  return useSyncExternalStore(
    width.subscribe,
    () => width.snapshot() >= minWidth,
    () => false,
  )
}

export function useWindowMetrics() {
  const { width, height } = useWindowValues()
  return {
    width: useSyncExternalStore(width.subscribe, width.snapshot, zero),
    height: useSyncExternalStore(height.subscribe, height.snapshot, zero),
  }
}

export function useSplitActions(initial = false) {
  const [manualSplit, setManualSplit] = useState(initial)
  const actions = useMemo<Actions>(
    () => ({
      toggleSplit: () => setManualSplit((v) => !v),
      openSplit: () => setManualSplit(true),
      closeSplit: () => setManualSplit(false),
    }),
    [],
  )
  return { manualSplit, actions }
}

const make = (
  a: Actions,
  canToggleSplit: boolean,
  patch?: Partial<DuoLayoutState>,
): DuoLayoutState => ({
  posture: 'single',
  isSplit: false,
  isPhysicalDuo: false,
  canToggleSplit,
  ...a,
  leftWidthPx: null,
  hingeGapPx: 0,
  topHeightPx: null,
  duoBookDockBounds: null,
  ...patch,
})

export const bookState = (a: Actions, leftWidthPx: number, hingeGapPx: number, left = 0) =>
  make(a, false, {
    posture: 'duo-book',
    isSplit: true,
    isPhysicalDuo: true,
    leftWidthPx,
    hingeGapPx,
    duoBookDockBounds: { left, width: leftWidthPx },
  })

export const fallbackState = (a: Actions, can: boolean, manual: boolean) =>
  make(a, can, can && manual ? { posture: 'wide-split', isSplit: true, hingeGapPx: 1 } : undefined)

export function resolveSpanning(
  spanning: boolean,
  segs: readonly Rect[],
  div: Rect | undefined,
  actions: Actions,
) {
  const [a, b] = segs
  if (!spanning || !a || !b) return null
  if (Math.abs(a.y - b.y) < 12 && b.x > a.x)
    return bookState(actions, a.width, Math.max(0, div?.width ?? b.x - (a.x + a.width)), a.x)
  if (Math.abs(a.x - b.x) < 12 && b.y > a.y)
    return make(actions, false, {
      posture: 'duo-tabletop',
      isSplit: true,
      isPhysicalDuo: true,
      hingeGapPx: Math.max(0, div?.height ?? b.y - (a.y + a.height)),
      topHeightPx: a.height,
    })
  return null
}
