import {
  platform,
  useHinge,
  useReservedRegions,
  useSizeClass,
  useSpanning,
  useWindowSegments,
  useWindowValues,
} from 'one'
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
  const { width, height } = useWindowValues()
  const currentWidth = useSyncExternalStore(
    width.subscribe,
    () => width.snapshot(),
    () => 0,
  )
  const currentHeight = useSyncExternalStore(
    height.subscribe,
    () => height.snapshot(),
    () => 0,
  )
  const canToggleSplit = currentWidth >= 900
  // Guard platform-specific foldable hooks (e.g. Android runtime omits useHinge).
  // typeof checks are runtime-constant per platform, preserving Rules of Hooks order.
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const hinge = typeof useHinge === 'function' ? useHinge() : null
  const sizeClass =
    typeof useSizeClass === 'function'
      ? useSizeClass()
      : { horizontal: 'compact' as const, vertical: 'regular' as const }

  const [manualSplit, setManualSplit] = useState(false)

  const toggleSplit = useCallback(() => setManualSplit((v) => !v), [])
  const openSplit = useCallback(() => setManualSplit(true), [])
  const closeSplit = useCallback(() => setManualSplit(false), [])

  return useMemo<DuoLayoutState>(() => {
    const division = regions.find((r) => r.kind === 'division')

    if (spanning && segments.length >= 2) {
      const first = segments[0]!
      const second = segments[1]!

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

    // Flat unfolded foldable (e.g. iPhone Duo Book 951x669) or native foldable hinge open:
    // even when the fold division is inactive in flat posture, keep true side-by-side split!
    // Exclude portrait tablets (e.g. iPad Pro 11" at 834x1210) by requiring landscape/square aspect.
    const hingeOpen = hinge?.status === 'fullyOpen' || hinge?.status === 'partiallyOpen'
    const isUnfoldedDuo =
      (hingeOpen && currentWidth >= 720) ||
      (platform === 'ios' &&
        sizeClass.horizontal === 'regular' &&
        currentWidth >= 820 &&
        currentWidth <= 1040 &&
        (currentHeight === 0 || currentWidth > currentHeight))

    if (isUnfoldedDuo) {
      const gap = division?.frame.width ? Math.max(1, division.frame.width) : 2
      const half = Math.floor((currentWidth - gap) / 2)
      return {
        posture: 'duo-book',
        isSplit: true,
        isPhysicalDuo: true,
        canToggleSplit: false,
        toggleSplit,
        openSplit,
        closeSplit,
        leftWidthPx: half,
        hingeGapPx: gap,
        topHeightPx: null,
        duoBookDockBounds: { left: 0, width: half },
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
    canToggleSplit,
    closeSplit,
    currentHeight,
    currentWidth,
    hinge?.status,
    manualSplit,
    openSplit,
    regions,
    segments,
    sizeClass.horizontal,
    spanning,
    toggleSplit,
  ])
}
