import { Button } from 'one/ui'
import { openExternalUrl } from '../../lib/native'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  const safeUrl = /^https?:\/\//i.test(url.trim()) ? url.trim() : null
  if (!safeUrl) return null
  return (
    <Button
      onClick={() => void openExternalUrl(safeUrl)}
      className="flex cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-ds-border bg-ds-surface-2 px-3.5 py-2.5 text-[13px] font-semibold text-ds-ink hover:bg-ds-hover active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
    >
      <span>{label ?? 'Verification Video'}</span>
      <span className="text-xs text-ds-emerald">Play</span>
    </Button>
  )
}
