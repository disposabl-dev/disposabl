export const DEFAULT_SPLIT_PCT = 30
export const MIN_SPLIT_PCT = 24
export const MAX_SPLIT_PCT = 55

export const clampSplitPercent = (pct: number) =>
  Number.isFinite(pct)
    ? Math.max(MIN_SPLIT_PCT, Math.min(MAX_SPLIT_PCT, Math.round(pct)))
    : DEFAULT_SPLIT_PCT

export function computeDraggedSplitPercent(
  startPct: number,
  deltaX: number,
  containerWidth: number,
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return clampSplitPercent(startPct)
  return clampSplitPercent(startPct + (deltaX / containerWidth) * 100)
}
