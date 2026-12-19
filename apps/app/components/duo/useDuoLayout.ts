import { useReservedRegions, useSpanning, useWindowSegments, useWindowValues } from 'one'
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'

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
  const spanning = useSpanning()
  const segments = useWindowSegments()
  const regions = useReservedRegions({ includeInactive: true })

  const [manualSplit, setManualSplit] = useState(false)

  const toggleSplit = useCallback(() => setManualSplit((v) => !v), [])
  const openSplit = useCallback(() => setManualSplit(true), [])
  const closeSplit = useCallback(() => setManualSplit(false), [])

  return useMemo<DuoLayoutState>(() => {
    if (spanning && segments.length >= 2) {
      const first = segments[0]!
      const second = segments[1]!
      const division = regions.find((r) => r.kind === 'division')

      const sideBySide = Math.abs(first.y - second.y) < 12 && second.x > first.x
      if (sideBySide) {
        const gap = Math.max(0, division?.frame.width ?? second.x - (first.x + first.width))
        return {
          posture: 'duo-book',
          isSplit: true,
          isPhysicalDuo: true,
          canToggleSplit: false,
          toggleSplit,
          openSplit,
          closeSplit,
          leftWidthPx: first.width,
          hingeGapPx: gap,
          topHeightPx: null,
          duoBookDockBounds: { left: first.x, width: first.width },
        }
      }

      const stacked = Math.abs(first.x - second.x) < 12 && second.y > first.y
      if (stacked) {
        const gap = Math.max(0, division?.frame.height ?? second.y - (first.y + first.height))
        return {
          posture: 'duo-tabletop',
          isSplit: true,
          isPhysicalDuo: true,
          canToggleSplit: false,
          toggleSplit,
          openSplit,
          closeSplit,
          leftWidthPx: null,
          hingeGapPx: gap,
          topHeightPx: first.height,
          duoBookDockBounds: null,
        }
      }
    }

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
  }, [canToggleSplit, closeSplit, manualSplit, openSplit, regions, segments, spanning, toggleSplit])
}
