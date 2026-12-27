import {
  platform,
  useHinge,
  useReservedRegions,
  useSizeClass,
  useSpanning,
  useWindowSegments,
} from 'one'
import { useMemo } from 'react'
import {
  bookState,
  fallbackState,
  resolveSpanning,
  useSplitActions,
  useWindowMetrics,
  type DuoLayoutState,
} from './useDuoLayoutBase'

export { useWidthAtLeast, type DuoLayoutState, type DuoPosture } from './useDuoLayoutBase'

export function useDuoLayout(): DuoLayoutState {
  const { width, height } = useWindowMetrics()
  const canToggle = width >= 900
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const hinge = typeof useHinge === 'function' ? useHinge() : null
  const sizeClass =
    typeof useSizeClass === 'function' ? useSizeClass() : { horizontal: 'compact' as const }
  const { manualSplit, actions } = useSplitActions(false)

  return useMemo(() => {
    const div = regions.find((r) => r.kind === 'division')?.frame
    const spanned = resolveSpanning(spanning, segments, div, actions)
    if (spanned) return spanned
    const hingeOpen = hinge?.status === 'fullyOpen' || hinge?.status === 'partiallyOpen'
    const iosBook =
      platform === 'ios' &&
      sizeClass.horizontal === 'regular' &&
      width >= 820 &&
      width <= 1040 &&
      (height === 0 || width > height)
    if ((hingeOpen && width >= 720) || iosBook) {
      const gap = div?.width ? Math.max(1, div.width) : 2
      return bookState(actions, Math.floor((width - gap) / 2), gap)
    }
    return fallbackState(actions, canToggle, manualSplit)
  }, [
    actions,
    canToggle,
    height,
    hinge?.status,
    manualSplit,
    regions,
    segments,
    sizeClass.horizontal,
    spanning,
    width,
  ])
}
