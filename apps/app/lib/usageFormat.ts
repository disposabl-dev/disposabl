const creditFormatter = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
})

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
})

export function formatCredits(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value < 0.01) return '<0.01'
  return creditFormatter.format(value)
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens < 1_000) return `${Math.round(tokens)} tok`
  if (tokens < 1_000_000) {
    const k = tokens / 1_000
    const formatted = k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, '')
    return `${formatted}k tok`
  }
  const m = tokens / 1_000_000
  return `${m.toFixed(1).replace(/\.0$/, '')}M tok`
}

export function formatRelativeTime(timestampMs: number, nowMs: number): string {
  if (!Number.isFinite(timestampMs)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return 'Just now'
  if (diffSec < 3_600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3_600)}h ago`
  if (diffSec < 7 * 86_400) return `${Math.floor(diffSec / 86_400)}d ago`
  return shortDateFormatter.format(new Date(timestampMs))
}
