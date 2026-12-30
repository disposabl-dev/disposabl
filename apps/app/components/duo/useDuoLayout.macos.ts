import { useMemo } from 'react'
import {
  fallbackState,
  useSplitActions,
  useWidthAtLeast,
  type DuoLayoutState,
} from './useDuoLayoutBase'

export { useWidthAtLeast, type DuoLayoutState, type DuoPosture } from './useDuoLayoutBase'

export function useDuoLayout(): DuoLayoutState {
  const canToggle = useWidthAtLeast(960)
  const { manualSplit, actions } = useSplitActions(false)
  return useMemo(
    () => fallbackState(actions, canToggle, manualSplit),
    [actions, canToggle, manualSplit],
  )
}
