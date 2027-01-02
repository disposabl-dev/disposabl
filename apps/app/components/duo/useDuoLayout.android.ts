import { useReservedRegions, useSpanning, useWindowSegments, useWindowValues } from 'one'
import { useCurrent, useDerive } from 'one/values'
import { useMemo } from 'react'
import {
  bookState,
  fallbackState,
  resolveSpanning,
  useSplitActions,
  type DuoLayoutState,
} from './useDuoLayoutBase'

export { useWidthAtLeast, type DuoLayoutState, type DuoPosture } from './useDuoLayoutBase'

export function useDuoLayout(): DuoLayoutState {
  const { width, height } = useWindowValues()
  const spanning = typeof useSpanning === 'function' ? useSpanning() : false
  const segments = typeof useWindowSegments === 'function' ? useWindowSegments() : []
  const regions =
    typeof useReservedRegions === 'function' ? useReservedRegions({ includeInactive: true }) : []
  const div = regions.find((r) => r.kind === 'division')?.frame
  const canToggle = useCurrent(
    useDerive(() => width.get() >= 600 && (!height.get() || height.get() >= 480), [width, height]),
  )
  const bookLeft = useCurrent(
    useDerive(() => {
      if (!div || !canToggle || div.height < div.width || width.get() < height.get() * 0.78) {
        return null
      }
      return div.x > 240 ? div.x : Math.floor((width.get() - Math.max(1, div.width)) / 2)
    }, [div, canToggle, width, height]),
  )
  const { manualSplit, actions } = useSplitActions(false)

  return useMemo(() => {
    const spanned = resolveSpanning(spanning, segments, div, actions)
    if (spanned) return spanned
    if (div && bookLeft !== null) return bookState(actions, bookLeft, Math.max(1, div.width))
    return fallbackState(actions, canToggle, manualSplit)
  }, [actions, bookLeft, canToggle, div, manualSplit, segments, spanning])
}
