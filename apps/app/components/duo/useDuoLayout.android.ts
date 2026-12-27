import { useReservedRegions, useSpanning, useWindowSegments } from 'one'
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
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const canToggle = width >= 600 && (height === 0 || height >= 480)
  const { manualSplit, actions } = useSplitActions(false)

  return useMemo(() => {
    const div = regions.find((r) => r.kind === 'division')?.frame
    const spanned = resolveSpanning(spanning, segments, div, actions)
    if (spanned) return spanned
    if (div && canToggle && div.height >= div.width && (height === 0 || width >= height * 0.78)) {
      const gap = Math.max(1, div.width || 1)
      return bookState(actions, div.x > 240 ? div.x : Math.floor((width - gap) / 2), gap)
    }
    return fallbackState(actions, canToggle, manualSplit)
  }, [actions, canToggle, height, manualSplit, regions, segments, spanning, width])
}
