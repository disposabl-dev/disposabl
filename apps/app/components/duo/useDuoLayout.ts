import {
  platform,
  useHinge,
  useReservedRegions,
  useSizeClass,
  useSpanning,
  useWindowSegments,
  useWindowValues,
} from 'one'
import { useCurrent, useDerive } from 'one/values'
import { useMemo } from 'react'
import {
  bookState,
  fallbackState,
  resolveSpanning,
  useSplitActions,
  useWidthAtLeast,
  type DuoLayoutState,
} from './useDuoLayoutBase'

export { useWidthAtLeast, type DuoLayoutState, type DuoPosture } from './useDuoLayoutBase'

export function useDuoLayout(): DuoLayoutState {
  const { width, height } = useWindowValues()
  const canToggle = useWidthAtLeast(900)
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const hinge = typeof useHinge === 'function' ? useHinge() : null
  const sizeClass =
    typeof useSizeClass === 'function' ? useSizeClass() : { horizontal: 'compact' as const }
  const { manualSplit, actions } = useSplitActions(false)

  const hingeOpen = hinge?.status === 'fullyOpen' || hinge?.status === 'partiallyOpen'
  const regularIos = platform === 'ios' && sizeClass.horizontal === 'regular'
  // Only a physical book layout needs exact pixels. Ordinary windows subscribe
  // to the toggle breakpoint and keep a stable null book width while resizing.
  const bookWidth = useCurrent(
    useDerive(() => {
      const w = width.get()
      if (hingeOpen && w >= 720) return w
      if (!regularIos || w < 820 || w > 1040) return null
      const h = height.get()
      return h === 0 || w > h ? w : null
    }, [width, height, hingeOpen, regularIos]),
  )

  return useMemo(() => {
    const div = regions.find((r) => r.kind === 'division')?.frame
    const spanned = resolveSpanning(spanning, segments, div, actions)
    if (spanned) return spanned
    if (bookWidth !== null) {
      const gap = div?.width ? Math.max(1, div.width) : 2
      return bookState(actions, Math.floor((bookWidth - gap) / 2), gap)
    }
    return fallbackState(actions, canToggle, manualSplit)
  }, [actions, bookWidth, canToggle, manualSplit, regions, segments, spanning])
}
