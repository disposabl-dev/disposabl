import { useWindowSize } from 'one'
import { useCallback, useMemo, useState } from 'react'
import type { DuoLayoutState } from './useDuoLayout'

export type { DuoLayoutState, DuoPosture } from './useDuoLayout'

export function useDuoLayout(): DuoLayoutState {
  const win = useWindowSize()
  const [manualSplit, setManualSplit] = useState(false)

  const toggleSplit = useCallback(() => setManualSplit((v) => !v), [])
  const openSplit = useCallback(() => setManualSplit(true), [])
  const closeSplit = useCallback(() => setManualSplit(false), [])

  return useMemo<DuoLayoutState>(() => {
    const canToggleSplit = win.width >= 960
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
  }, [closeSplit, manualSplit, openSplit, toggleSplit, win.width])
}
