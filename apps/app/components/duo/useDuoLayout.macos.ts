import { useWindowValues } from 'one'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type { DuoLayoutState } from './useDuoLayout'

export type { DuoLayoutState, DuoPosture } from './useDuoLayout'

export function useWidthAtLeast(minWidth: number): boolean {
  const { width } = useWindowValues()
  return useSyncExternalStore(
    width.subscribe,
    () => width.snapshot() >= minWidth,
    () => false,
  )
}

export function useDuoLayout(): DuoLayoutState {
  const canToggleSplit = useWidthAtLeast(960)
  // macOS flagship studio opens with split live preview + unified releases enabled by default.
  const [manualSplit, setManualSplit] = useState(true)

  const toggleSplit = useCallback(() => setManualSplit((v) => !v), [])
  const openSplit = useCallback(() => setManualSplit(true), [])
  const closeSplit = useCallback(() => setManualSplit(false), [])

  return useMemo<DuoLayoutState>(() => {
    if (canToggleSplit && manualSplit) {
      return {
        posture: 'wide-split',
        isSplit: true,
        isPhysicalDuo: false,
        canToggleSplit: true,
        toggleSplit,
        openSplit,
        closeSplit,
        leftWidthPx: null,
        hingeGapPx: 1,
        topHeightPx: null,
        duoBookDockBounds: null,
      }
    }
    return {
      posture: 'single',
      isSplit: false,
      isPhysicalDuo: false,
      canToggleSplit,
      toggleSplit,
      openSplit,
      closeSplit,
      leftWidthPx: null,
      hingeGapPx: 0,
      topHeightPx: null,
      duoBookDockBounds: null,
    }
  }, [canToggleSplit, closeSplit, manualSplit, openSplit, toggleSplit])
}
