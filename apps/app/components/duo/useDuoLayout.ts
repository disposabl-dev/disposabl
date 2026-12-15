import { useHinge, useReservedRegions, useSpanning, useWindowSegments, useWindowSize } from 'one'
import { useCallback, useMemo, useState } from 'react'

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

export function useDuoLayout(): DuoLayoutState {
  const win = useWindowSize()
  const spanning = useSpanning()
  const segments = useWindowSegments()
  const regions = useReservedRegions({ includeInactive: true })
  const hinge = useHinge()

  const [manualSplit, setManualSplit] = useState(false)

  const toggleSplit = useCallback(() => setManualSplit((v) => !v), [])
  const openSplit = useCallback(() => setManualSplit(true), [])
  const closeSplit = useCallback(() => setManualSplit(false), [])

  return useMemo<DuoLayoutState>(() => {
    const canToggleSplit = win.width >= 960
    const hingeStatus = hinge?.status

    // Detect physical dual-screen / foldable iPhone Duo posture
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
      if (stacked && (hingeStatus === 'partiallyOpen' || hingeStatus === 'fullyOpen' || division)) {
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
  }, [
    closeSplit,
    hinge?.status,
    manualSplit,
    openSplit,
    regions,
    segments,
    spanning,
    toggleSplit,
    win.width,
  ])
}
