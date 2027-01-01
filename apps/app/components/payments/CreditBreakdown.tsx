import { Button, RollingNumber } from '@disposabl/kit/client/ui'
import { cn } from '@disposabl/kit/client/ui/utils'
import { useConvexAuth, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useState } from 'react'
import { api } from '../../../../packages/backend/convex/_generated/api'
import { formatCredits, formatRelativeTime, formatTokenCount } from '../../lib/usageFormat'
import { Glyph } from '../design/Icons'

export { formatCredits, formatRelativeTime, formatTokenCount }
export type CreditBreakdownData = NonNullable<FunctionReturnType<typeof api.usage.breakdown>>

const BAR =
  'h-full min-w-1 transition-[flex-grow] duration-200 ease-out motion-reduce:transition-none'

export function CreditBreakdownCard({
  data,
  loading = false,
}: {
  data: CreditBreakdownData | null | undefined
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
    if (!open) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [data, open])

  if (!loading && !data) return null
  const empty = !loading && data!.sampledCount === 0
  const buckets = data
    ? ([
        ['AI inference', 'bg-brand', data.aiCredits, data.aiPct, data.aiCount, 'call', 'calls'],
        [
          'Sandbox compute',
          'bg-foreground/50',
          data.computeCredits,
          data.computePct,
          data.computeCount,
          'slot',
          'slots',
        ],
      ] as const)
    : []

  return (
    <section
      aria-label="Recent usage"
      aria-busy={loading || undefined}
      className={cn(
        'flex w-full min-w-0 flex-col rounded-xl bg-muted/40 p-4',
        empty ? 'gap-2' : 'gap-3',
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-muted-foreground">Recent usage</span>
        <span
          className={cn(
            'shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums',
            loading ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          {loading ? (
            '…'
          ) : empty ? (
            '0 cr'
          ) : (
            <RollingNumber value={data!.totalCredits} format={formatCredits} suffix=" cr" />
          )}
        </span>
      </div>

      {loading ? (
        <>
          <div className="h-2 w-full rounded-full bg-border" aria-hidden="true" />
          <div
            className="grid grid-cols-1 gap-2.5 min-[320px]:grid-cols-2 min-[320px]:gap-3"
            aria-hidden="true"
          >
            {['w-20', 'w-24'].map((w) => (
              <div key={w} className="flex min-w-0 flex-col gap-1.5">
                <div className={`h-3 max-w-full ${w} rounded bg-border`} />
                <div className="h-4 w-16 max-w-full rounded bg-border" />
              </div>
            ))}
          </div>
        </>
      ) : empty ? (
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          No recent credit usage yet.
        </p>
      ) : (
        <>
          <div
            role="img"
            aria-label={`Credit spend split: AI inference ${data!.aiPct}%, Sandbox compute ${data!.computePct}%`}
            className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-border"
          >
            {buckets.map(([lbl, bg, , pct]) =>
              pct > 0 ? (
                <div
                  key={lbl}
                  style={{ flexGrow: Math.max(0, pct), flexBasis: 0 }}
                  className={cn(BAR, bg)}
                />
              ) : null,
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 min-[320px]:grid-cols-2 min-[320px]:gap-3">
            {buckets.map(([lbl, bg, cr, pct, cnt, s, p]) => (
              <div key={lbl} className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-start gap-1.5">
                  <span
                    className={cn('mt-[5px] h-2 w-2 shrink-0 rounded-full', bg)}
                    aria-hidden="true"
                  />
                  <span className="text-xs font-medium text-muted-foreground wrap-anywhere">
                    {lbl}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-1.5">
                  <span className="text-sm font-semibold text-foreground tabular-nums">
                    {formatCredits(cr)} cr
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">{pct}%</span>
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {cnt.toLocaleString()} {cnt === 1 ? s : p}
                </span>
              </div>
            ))}
          </div>

          {data!.entries.length > 0 ? (
            <div className={cn('border-t border-border pt-1', !open && '-mb-2')}>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={open}
                className="min-h-12 w-full justify-between px-0 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground sm:min-h-11"
                onClick={() => setOpen((v) => !v)}
              >
                <span className="inline-flex items-baseline gap-1.5">
                  <span>Activity</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {data!.entries.length}
                  </span>
                </span>
                <span
                  className={cn(
                    'inline-flex shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none',
                    open && 'rotate-180',
                  )}
                >
                  <Glyph name="chevron-down" size={14} />
                </span>
              </Button>
              {open ? (
                <div role="list" className="flex flex-col divide-y divide-border pt-1">
                  {data!.entries.map((e) => (
                    <div
                      key={e.id}
                      role="listitem"
                      className="flex items-start justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span
                          aria-hidden="true"
                          className={cn(
                            'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                            e.kind === 'compute' ? 'bg-foreground/50' : 'bg-brand',
                          )}
                        />
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="text-xs font-medium text-foreground wrap-anywhere">
                            {e.label}
                          </span>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                            <span>{e.kind === 'compute' ? 'Sandbox' : 'AI'}</span>
                            {e.tokens ? <span>{formatTokenCount(e.tokens)}</span> : null}
                            <span>{formatRelativeTime(e.finishedAt, now)}</span>
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 whitespace-nowrap text-end text-xs font-medium text-foreground tabular-nums">
                        {formatCredits(e.credits)} cr
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}

export function CreditBreakdown({ limit }: { limit?: number }) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const breakdown = useQuery(
    api.usage.breakdown,
    isAuthenticated ? (limit !== undefined ? { limit } : {}) : 'skip',
  )
  if (isLoading || !isAuthenticated || breakdown === null) return null
  return <CreditBreakdownCard data={breakdown} loading={breakdown === undefined} />
}
export default CreditBreakdown
