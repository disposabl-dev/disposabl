import { useConvexAuth, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { RollingNumber } from '../ui/rolling-number'

export type CreditBreakdownData = NonNullable<FunctionReturnType<typeof api.usage.breakdown>>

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
  if (diffSec < 45) return 'Just now'
  if (diffSec < 3_600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3_600)}h ago`
  if (diffSec < 7 * 86_400) return `${Math.floor(diffSec / 86_400)}d ago`
  return shortDateFormatter.format(new Date(timestampMs))
}

export function CreditBreakdownCard({
  data,
  loading = false,
}: {
  data: CreditBreakdownData | null | undefined
  loading?: boolean
}) {
  const [activityOpen, setActivityOpen] = useState(false)
  const [now, setNow] = useState<number>(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    if (!activityOpen) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [data, activityOpen])

  if (loading) {
    return (
      <section
        aria-label="Recent usage"
        aria-busy="true"
        className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4"
      >
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-xs font-medium text-muted-foreground">Recent usage</span>
          <span className="text-sm font-semibold text-muted-foreground tabular-nums">…</span>
        </div>
        <div className="h-2 w-full rounded-full bg-border" aria-hidden="true" />
        <div className="grid grid-cols-2 gap-3" aria-hidden="true">
          <div className="flex flex-col gap-1.5">
            <div className="h-3 w-20 rounded bg-border" />
            <div className="h-4 w-16 rounded bg-border" />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="h-3 w-24 rounded bg-border" />
            <div className="h-4 w-16 rounded bg-border" />
          </div>
        </div>
      </section>
    )
  }

  if (!data) return null

  if (data.sampledCount === 0) {
    return (
      <section aria-label="Recent usage" className="flex flex-col gap-2 rounded-xl bg-muted/40 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-xs font-medium text-muted-foreground">Recent usage</span>
          <span className="text-sm font-semibold text-foreground tabular-nums">0 cr</span>
        </div>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          No recent credit usage yet.
        </p>
      </section>
    )
  }

  return (
    <section aria-label="Recent usage" className="flex flex-col gap-3 rounded-xl bg-muted/40 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-medium text-muted-foreground">Recent usage</span>
        <span className="text-sm font-semibold text-foreground tabular-nums">
          <RollingNumber value={data.totalCredits} format={formatCredits} suffix=" cr" />
        </span>
      </div>

      <div
        role="img"
        aria-label={`Credit spend split: AI inference ${data.aiPct}%, Sandbox compute ${data.computePct}%`}
        className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-border"
      >
        {data.aiPct > 0 ? (
          <div
            style={{ width: `${data.aiPct}%` }}
            className="h-full min-w-1 bg-brand transition-[width] duration-200 ease-out motion-reduce:transition-none"
          />
        ) : null}
        {data.computePct > 0 ? (
          <div
            style={{ width: `${data.computePct}%` }}
            className="h-full min-w-1 bg-foreground/50 transition-[width] duration-200 ease-out motion-reduce:transition-none"
          />
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden="true" />
            <span className="text-xs font-medium text-muted-foreground wrap-anywhere">
              AI inference
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-sm font-semibold text-foreground tabular-nums">
              {formatCredits(data.aiCredits)} cr
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">{data.aiPct}%</span>
          </div>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {data.aiCount.toLocaleString()} {data.aiCount === 1 ? 'call' : 'calls'}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-foreground/50" aria-hidden="true" />
            <span className="text-xs font-medium text-muted-foreground wrap-anywhere">
              Sandbox compute
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <span className="text-sm font-semibold text-foreground tabular-nums">
              {formatCredits(data.computeCredits)} cr
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">{data.computePct}%</span>
          </div>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {data.computeCount.toLocaleString()} {data.computeCount === 1 ? 'slot' : 'slots'}
          </span>
        </div>
      </div>

      {data.entries.length > 0 ? (
        <div className={cn('border-t border-border pt-1', !activityOpen && '-mb-2')}>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={activityOpen}
            className="min-h-12 w-full justify-between px-0 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground sm:min-h-11"
            onClick={() => setActivityOpen((open) => !open)}
          >
            <span className="inline-flex items-baseline gap-1.5">
              <span>Activity</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {data.entries.length}
              </span>
            </span>
            <svg
              width={14}
              height={14}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={cn(
                'shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none',
                activityOpen && 'rotate-180',
              )}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </Button>

          {activityOpen ? (
            <div role="list" className="flex flex-col divide-y divide-border pt-1">
              {data.entries.map((entry) => {
                const tokenLabel = entry.tokens ? formatTokenCount(entry.tokens) : ''
                return (
                  <div
                    key={entry.id}
                    role="listitem"
                    className="flex items-start justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                          entry.kind === 'compute' ? 'bg-foreground/50' : 'bg-brand',
                        )}
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-xs font-medium text-foreground wrap-anywhere">
                          {entry.label}
                        </span>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                          <span>{entry.kind === 'compute' ? 'Sandbox' : 'AI'}</span>
                          {tokenLabel ? <span>{tokenLabel}</span> : null}
                          <span>{formatRelativeTime(entry.finishedAt, now)}</span>
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 text-end text-xs font-medium text-foreground tabular-nums">
                      {formatCredits(entry.credits)} cr
                    </span>
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

export function CreditBreakdown({ limit }: { limit?: number }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const breakdown = useQuery(
    api.usage.breakdown,
    isAuthenticated ? (limit !== undefined ? { limit } : {}) : 'skip',
  )

  if (isLoading || !isAuthenticated) return null
  if (breakdown === null) return null

  return <CreditBreakdownCard data={breakdown} loading={breakdown === undefined} />
}

export default CreditBreakdown
