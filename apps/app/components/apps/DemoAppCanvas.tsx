import { useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'
import { Glyph } from '../design/Icons'

export type DemoChecklistItem = { id: string; title: string; meta: string; done: boolean }

export const INITIAL_SNOWGLOBE_ITEMS: readonly DemoChecklistItem[] = [
  { id: 'sg1', title: 'Glass dome refraction', meta: 'WebGPU · Astra 6.3', done: false },
  { id: 'sg2', title: 'Warm cabin lighting', meta: 'HDR · 60 fps', done: false },
  { id: 'sg3', title: 'Swirling snow shaders', meta: 'Shake active', done: false },
  { id: 'sg4', title: 'Gift reveal card', meta: 'Ready', done: true },
]

export const INITIAL_INBOX_ITEMS: readonly DemoChecklistItem[] = [
  { id: 'i1', title: 'App Store Connect · Build 42', meta: 'TestFlight Ready', done: false },
  { id: 'i2', title: 'Design review · Holiday kit', meta: '2m ago', done: false },
  { id: 'i3', title: 'Convex · Production deploy', meta: '14m ago', done: true },
]

export type DriftLapState = {
  mode: 'ready' | 'race' | 'garage'
  lap: number
  bestMs: number
  deltaMs: number
}

export const INITIAL_DRIFT_STATE: DriftLapState = {
  mode: 'ready',
  lap: 1,
  bestMs: 72400,
  deltaMs: -420,
}

const DRIFT_SECTORS = [
  { label: 'Sector 1', time: '00:22.18', racePct: 100, idlePct: 88, accent: true },
  { label: 'Sector 2', time: '00:26.14', racePct: 92, idlePct: 76, accent: false },
  { label: 'Sector 3', time: '00:24.08', racePct: 78, idlePct: 64, accent: false },
] as const

const FILTER_TABS = ['all', 'open', 'done'] as const

const BTN_INTERACTIVE =
  'inline-flex cursor-pointer items-center justify-center font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

function formatLapTime(ms: number): string {
  const mins = Math.floor(ms / 60000)
  const secs = Math.floor((ms % 60000) / 1000)
  const hundredths = Math.floor((ms % 1000) / 10)
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`
}

/**
 * Interactive preview for demo apps inside Web & iPhone frames.
 * Accepts optional controlled state so Web & iPhone stay synced live on the landing hero.
 */
export function DemoAppCanvas({
  app,
  compact = false,
  url,
  items: controlledItems,
  onToggleItem,
  filter: controlledFilter,
  onFilterChange,
  driftState: controlledDrift,
  onDriftChange,
}: {
  app: AppItem
  compact?: boolean
  url?: string
  items?: readonly DemoChecklistItem[]
  onToggleItem?: (id: string) => void
  filter?: 'all' | 'open' | 'done'
  onFilterChange?: (next: 'all' | 'open' | 'done') => void
  driftState?: DriftLapState
  onDriftChange?: (next: DriftLapState) => void
}) {
  const isDrift = app.slug === 'neon-drift'
  const isInbox = app.slug === 'inbox-zero'
  const [localItems, setLocalItems] = useState<DemoChecklistItem[]>(() =>
    (isInbox ? INITIAL_INBOX_ITEMS : INITIAL_SNOWGLOBE_ITEMS).map((x) => ({ ...x })),
  )
  const [localFilter, setLocalFilter] = useState<'all' | 'open' | 'done'>('all')
  const [localDrift, setLocalDrift] = useState<DriftLapState>(INITIAL_DRIFT_STATE)

  const items = controlledItems ?? localItems
  const filter = controlledFilter ?? localFilter
  const drift = controlledDrift ?? localDrift

  const updateDrift = (next: DriftLapState) =>
    onDriftChange ? onDriftChange(next) : setLocalDrift(next)
  const updateFilter = (next: 'all' | 'open' | 'done') =>
    onFilterChange ? onFilterChange(next) : setLocalFilter(next)
  const toggleItem = (id: string) => {
    hapticSelection()
    if (onToggleItem) onToggleItem(id)
    else setLocalItems((prev) => prev.map((it) => (it.id === id ? { ...it, done: !it.done } : it)))
  }

  if (isDrift) {
    const currentMs = drift.mode === 'race' ? drift.bestMs + drift.deltaMs : drift.bestMs
    return (
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col justify-between gap-4 bg-ds-screen text-ds-ink box-border',
          compact ? 'p-4' : 'p-6',
        )}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <div
                className={cn(
                  'font-display font-semibold leading-tight',
                  compact ? 'text-lg' : 'text-xl',
                )}
              >
                Neon Drift
              </div>
              <div className="mt-1 text-xs text-ds-ink-muted">
                {drift.mode === 'garage'
                  ? 'Midnight GT · Street Spec'
                  : `Lap ${drift.lap} · Rain Circuit`}
              </div>
            </div>
            <span
              className={cn(
                'font-mono text-xs font-medium tabular-nums',
                drift.mode === 'race' ? 'text-ds-coral' : 'text-ds-ink-secondary',
              )}
            >
              {drift.mode === 'race' ? '-0.42s' : '60 fps'}
            </span>
          </div>

          <div
            className={cn(
              'flex flex-col gap-3 rounded-xl border border-ds-border bg-ds-screen-card',
              compact ? 'p-3' : 'p-4',
            )}
          >
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-ds-ink-muted">
                {drift.mode === 'race' ? 'Live split' : 'Best lap'}
              </span>
              <span
                className={cn(
                  'font-mono font-medium leading-none tabular-nums text-ds-ink',
                  compact ? 'text-[22px]' : 'text-[28px]',
                )}
              >
                {formatLapTime(currentMs)}
              </span>
            </div>

            <div className="flex flex-col gap-2">
              {DRIFT_SECTORS.map((sec) => (
                <div key={sec.label} className="flex flex-col gap-1">
                  <div className="flex justify-between text-[11px] tabular-nums text-ds-ink-muted">
                    <span>{sec.label}</span>
                    <span className="font-mono">{sec.time}</span>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded bg-ds-border">
                    <div
                      className={cn(
                        'h-full rounded',
                        sec.accent ? 'bg-ds-coral' : 'bg-ds-ink-secondary',
                      )}
                      style={{ width: `${drift.mode === 'race' ? sec.racePct : sec.idlePct}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-row gap-2">
          <button
            type="button"
            className={cn(
              BTN_INTERACTIVE,
              'min-h-11 sm:min-h-9 flex-1 rounded-lg border-0 bg-ds-inverse text-[13px] font-medium text-ds-inverse-ink hover:opacity-90',
            )}
            onClick={() => {
              hapticSelection()
              if (url) void openExternalUrl(url)
              else
                updateDrift(
                  drift.mode === 'race'
                    ? { ...drift, mode: 'ready', lap: drift.lap + 1, bestMs: drift.bestMs - 180 }
                    : { ...drift, mode: 'race' },
                )
            }}
          >
            {drift.mode === 'race' ? 'Finish lap' : 'Run ghost lap'}
          </button>
          <button
            type="button"
            className={cn(
              BTN_INTERACTIVE,
              'min-h-11 sm:min-h-9 rounded-lg border border-ds-border-strong bg-ds-screen-card px-3 text-[13px] font-medium text-ds-ink hover:bg-ds-hover',
            )}
            onClick={() => {
              hapticSelection()
              if (url) void openExternalUrl(url)
              else updateDrift({ ...drift, mode: drift.mode === 'garage' ? 'ready' : 'garage' })
            }}
          >
            {drift.mode === 'garage' ? 'Track' : 'Garage'}
          </button>
        </div>
      </div>
    )
  }

  const doneCount = items.filter((i) => i.done).length
  const remainingCount = items.length - doneCount
  const visible = items.filter((i) =>
    filter === 'open' ? !i.done : filter === 'done' ? i.done : true,
  )
  const nextUp = items.find((i) => !i.done)

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col justify-between gap-3 overflow-hidden bg-ds-screen text-ds-ink box-border',
        compact ? 'p-4' : 'p-5',
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div
              className={cn(
                'font-display font-semibold leading-tight',
                compact ? 'text-lg' : 'text-xl',
              )}
            >
              {isInbox ? 'Inbox' : app.name}
            </div>
            <div className="mt-1 text-xs text-ds-ink-muted">
              {isInbox
                ? `${remainingCount} to triage`
                : `${remainingCount} layers · ${doneCount} baked`}
            </div>
          </div>
          <span className="font-mono text-xs font-medium tabular-nums text-ds-ink-secondary">
            {doneCount}/{items.length}
          </span>
        </div>

        <div
          className={cn(
            'grid min-h-0 items-start gap-3',
            compact ? 'grid-cols-1' : 'grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)]',
          )}
        >
          <div className="flex flex-col gap-2 overflow-hidden">
            {visible.slice(0, compact ? 3 : 4).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => toggleItem(item.id)}
                className={cn(
                  BTN_INTERACTIVE,
                  'w-full justify-between gap-2 rounded-[10px] border border-ds-border bg-ds-screen-card text-start hover:bg-ds-hover',
                  compact ? 'px-3 py-2' : 'p-3',
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ds-inverse-ink',
                      item.done
                        ? 'border border-transparent bg-ds-inverse'
                        : 'border-[1.5px] border-ds-border-strong bg-transparent',
                    )}
                  >
                    {item.done ? <Glyph name="check" size={11} /> : null}
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span
                      className={cn(
                        'wrap-anywhere text-[13px] font-medium',
                        item.done ? 'text-ds-ink-muted line-through' : 'text-ds-ink',
                      )}
                    >
                      {item.title}
                    </span>
                    <span className="text-[11px] tabular-nums text-ds-ink-muted">{item.meta}</span>
                  </div>
                </div>
                <Glyph name="chevron-right" size={12} color="var(--ds-ink-muted)" />
              </button>
            ))}
          </div>

          {!compact ? (
            <div className="flex flex-col gap-3 rounded-xl border border-ds-border bg-ds-screen-card p-4">
              <span className="text-xs text-ds-ink-muted">
                {nextUp ? (isInbox ? 'Next item' : '3D engine') : 'Status'}
              </span>
              <div
                className={cn(
                  'font-mono text-[28px] font-medium leading-none tabular-nums',
                  nextUp ? 'text-ds-ink' : 'text-ds-emerald',
                )}
              >
                {nextUp ? (isInbox ? `${remainingCount} open` : '60 fps') : 'Done'}
              </div>
              <div className="text-[13px] leading-[1.4] text-ds-ink-secondary">
                {nextUp ? nextUp.title : 'All 3D layers ready to share'}
              </div>
              <div className="h-1 w-full overflow-hidden rounded bg-ds-border">
                <div
                  className="h-full rounded bg-ds-coral"
                  style={{ width: `${Math.round((doneCount / Math.max(1, items.length)) * 100)}%` }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex justify-center pt-1">
        <div className="inline-flex items-center gap-1 rounded-[10px] border border-ds-border bg-ds-surface-2 p-1">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                hapticSelection()
                updateFilter(tab)
              }}
              className={cn(
                BTN_INTERACTIVE,
                'min-h-7 rounded-md border-0 px-3 text-xs font-medium capitalize',
                filter === tab
                  ? 'bg-ds-inverse text-ds-inverse-ink'
                  : 'bg-transparent text-ds-ink-secondary hover:text-ds-ink',
              )}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
