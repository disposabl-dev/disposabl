import {
  useReservedRegions,
  useSizeClass,
  useSpanning,
  useWindowSegments,
  useWindowValues,
} from 'one'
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

/**
 * Android foldable & tablet layout hook: reads genuine `useSpanning`, `useWindowSegments`,
 * `useReservedRegions`, and `useSizeClass` (safely guarding runtime availability without `useHinge`)
 * so Pixel Fold / Galaxy Z Fold unfold cleanly into Book and Tabletop Duo postures.
 */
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
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const sizeClass =
    typeof useSizeClass === 'function'
      ? useSizeClass()
      : { horizontal: 'compact' as const, vertical: 'regular' as const }
  const isRegularTabletOrFoldable =
    currentWidth >= 840 || (sizeClass.horizontal === 'regular' && sizeClass.vertical === 'regular')
  const canToggleSplit = isRegularTabletOrFoldable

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

    // Flat unfolded Android foldable (e.g. Pixel Fold / Galaxy Z Fold) where a vertical fold
    // division exists in the window even when inactive in flat posture.
    if (
      division &&
      sizeClass.horizontal === 'regular' &&
      sizeClass.vertical === 'regular' &&
      currentWidth >= 600 &&
      division.frame.height >= division.frame.width &&
      (currentHeight === 0 || currentWidth >= currentHeight * 0.85)
    ) {
      const gap = Math.max(1, division.frame.width || 1)
      const leftWidth =
        division.frame.x > 240 ? division.frame.x : Math.floor((currentWidth - gap) / 2)
      return {
        posture: 'duo-book',
        isSplit: true,
        isPhysicalDuo: true,
        canToggleSplit: false,
        toggleSplit,
        openSplit,
        closeSplit,
        leftWidthPx: leftWidth,
        hingeGapPx: gap,
        topHeightPx: null,
        duoBookDockBounds: { left: 0, width: leftWidth },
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
    manualSplit,
    openSplit,
    regions,
    segments,
    sizeClass.horizontal,
    sizeClass.vertical,
    spanning,
    toggleSplit,
  ])
}
