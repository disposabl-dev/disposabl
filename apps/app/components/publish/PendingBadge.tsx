import { Badge } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { computeFocusedDiff, formatFieldValueForDisplay } from '@disposabl/store-clients/formatters'
import { useEffect, useRef, useState } from 'react'
import type { PendingFieldDetail } from './storePreviewModel'

const STATUS_LABEL: Record<PendingFieldDetail['draftStatus'], string> = {
  draft: 'Staged draft',
  dry_run_passed: 'Dry-run passed',
  pushing: 'Submitting',
  submitted: 'Submitted · In review',
  failed: 'Push failed',
}

const POLICY_LABEL: Record<PendingFieldDetail['policy'], string> = {
  auto_approve: 'Auto-approve',
  requires_review: 'Requires review',
  requires_new_release: 'New release',
}

/**
 * Exclamation indicator (`!`) shown beside any field or media item that has a pending
 * update on a LIVE store listing. Hovering (desktop) or clicking/focusing reveals the
 * exact status, policy, and before -> after diff.
 */
export function PendingBadge({
  pending,
  label,
  align = 'end',
}: {
  pending: PendingFieldDetail
  label: string
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const hostRef = useRef<HTMLSpanElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onKey = (e: Event) => {
      if ((e as KeyboardEvent).key === 'Escape') {
        setOpen(false)
        setPinned(false)
        triggerRef.current?.focus()
      }
    }
    const onPointerDown = (e: Event) => {
      const target = (e as MouseEvent).target as Node | null
      if (hostRef.current && target && !hostRef.current.contains(target)) {
        setOpen(false)
        setPinned(false)
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  const beforeText = formatFieldValueForDisplay(pending.field, pending.before)
  const afterText = formatFieldValueForDisplay(pending.field, pending.after)
  const diff = pending.op === 'set' ? computeFocusedDiff(beforeText, afterText, 72) : null

  return (
    <span
      ref={hostRef}
      className="relative inline-flex shrink-0 items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        if (!pinned) setOpen(false)
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Pending update for ${label}`}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setPinned((prev) => {
            const next = !prev
            setOpen(next)
            return next
          })
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          if (!pinned) setOpen(false)
        }}
        className="group -mx-2.5 -my-3 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ds-focus sm:-mx-1.5 sm:-my-1.5 sm:min-h-8 sm:min-w-8"
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-bold leading-none transition-opacity duration-[120ms] group-hover:opacity-85 motion-reduce:transition-none',
            pending.draftStatus === 'failed'
              ? 'border-destructive/40 bg-destructive/15 text-destructive'
              : 'border-[light-dark(rgba(180,83,9,0.42),rgba(251,191,36,0.48))] bg-[light-dark(rgba(245,158,11,0.16),rgba(251,191,36,0.2))] text-[light-dark(#92400e,#fde68a)]',
          )}
        >
          !
        </span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label={`Pending update details for ${label}`}
          className={cn(
            'absolute top-[calc(100%+8px)] z-40 w-[min(320px,82vw)] rounded-xl border border-ds-border-strong bg-ds-surface p-3.5 text-start font-sans text-xs text-ds-ink shadow-ds-lg',
            align === 'end' ? 'end-0' : 'start-0',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold text-ds-ink">{label}</span>
            <Badge
              variant={
                pending.draftStatus === 'failed'
                  ? 'destructive'
                  : pending.draftStatus === 'dry_run_passed'
                    ? 'success'
                    : 'warning'
              }
            >
              {STATUS_LABEL[pending.draftStatus]}
            </Badge>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ds-ink-muted">
            <span className="rounded bg-ds-surface-2 px-1.5 py-0.5 font-medium text-ds-ink-secondary">
              {POLICY_LABEL[pending.policy]}
            </span>
            {pending.revision ? (
              <span className="font-mono tabular-nums">rev {pending.revision}</span>
            ) : null}
          </div>

          {diff && diff.segments.length > 0 ? (
            <div className="mt-2.5 max-h-40 overflow-y-auto rounded-lg bg-ds-surface-2 p-2.5 text-[12px] leading-relaxed whitespace-pre-wrap break-words">
              {diff.segments.map((seg, idx) =>
                seg.type === 'added' ? (
                  <span
                    key={idx}
                    className="rounded-xs bg-[light-dark(rgba(16,185,129,0.18),rgba(52,211,153,0.22))] px-0.5 text-[light-dark(#065f46,#a7f3d0)]"
                  >
                    {seg.text}
                  </span>
                ) : seg.type === 'removed' ? (
                  <span
                    key={idx}
                    className="rounded-xs bg-[light-dark(rgba(239,68,68,0.15),rgba(248,113,113,0.2))] px-0.5 text-[light-dark(#991b1b,#fecaca)] line-through"
                  >
                    {seg.text}
                  </span>
                ) : (
                  <span key={idx} className="text-ds-ink-secondary">
                    {seg.text}
                  </span>
                ),
              )}
            </div>
          ) : (
            <p className="mt-2 mb-0 rounded-lg bg-ds-surface-2 px-2.5 py-2 text-[12px] text-ds-ink-secondary">
              Pending media {pending.op}
              {pending.mediaFileName ? `: ${pending.mediaFileName}` : ''}
            </p>
          )}

          <p className="mt-2 mb-0 text-[11px] leading-snug text-ds-ink-muted">
            {pending.policyReason}
          </p>
        </div>
      ) : null}
    </span>
  )
}
