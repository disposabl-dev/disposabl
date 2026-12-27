import { useState, type ReactNode } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'
import { MetaStack } from '../shared/SettingRow'

export type DemoChecklistItem = { id: string; title: string; meta: string; done: boolean }
export type DriftLapState = {
  mode: 'ready' | 'race' | 'garage'
  lap: number
  bestMs: number
  deltaMs: number
}
export type DemoState = {
  items: DemoChecklistItem[]
  filter: 'all' | 'open' | 'done'
  drift: DriftLapState
}

const INITIAL_SNOWGLOBE_ITEMS: readonly DemoChecklistItem[] = [
  { id: 'sg1', title: 'Glass dome refraction', meta: 'WebGPU · Astra 6.3', done: false },
  { id: 'sg2', title: 'Warm cabin lighting', meta: 'HDR · 60 fps', done: false },
  { id: 'sg3', title: 'Swirling snow shaders', meta: 'Shake active', done: false },
  { id: 'sg4', title: 'Gift reveal card', meta: 'Ready', done: true },
]

const INITIAL_INBOX_ITEMS: readonly DemoChecklistItem[] = [
  { id: 'i1', title: 'App Store Connect · Build 42', meta: 'TestFlight Ready', done: false },
  { id: 'i2', title: 'Design review · Holiday kit', meta: '2m ago', done: false },
  { id: 'i3', title: 'Convex · Production deploy', meta: '14m ago', done: true },
]

export const initialDemoState = (slug?: string): DemoState => ({
  items: (slug === 'inbox-zero' ? INITIAL_INBOX_ITEMS : INITIAL_SNOWGLOBE_ITEMS).map((item) => ({
    ...item,
  })),
  filter: 'all',
  drift: { mode: 'ready', lap: 1, bestMs: 72400, deltaMs: -420 },
})

const SECTORS = [
  ['Sector 1', '00:22.18', 100, 88, true],
  ['Sector 2', '00:26.14', 92, 76, false],
  ['Sector 3', '00:24.08', 78, 64, false],
] as const
const BTN =
  'inline-flex cursor-pointer items-center justify-center font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
const PRI_BTN = `${BTN} min-h-11 flex-1 rounded-lg border-0 bg-ds-inverse text-[13px] font-medium text-ds-inverse-ink hover:opacity-90 sm:min-h-9`
const SEC_BTN = `${BTN} min-h-11 rounded-lg border border-ds-border-strong bg-ds-screen-card px-3 text-[13px] font-medium text-ds-ink hover:bg-ds-hover sm:min-h-9`
const ITEM_BTN = `${BTN} w-full justify-between gap-2 rounded-[10px] border border-ds-border bg-ds-screen-card text-start hover:bg-ds-hover`
const DOT =
  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ds-inverse-ink'

const fmtLap = (ms: number) =>
  `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 10)).padStart(2, '0')}`
const Bar = ({ pct, accent = true }: { pct: number; accent?: boolean }) => (
  <div className="h-1 w-full overflow-hidden rounded bg-ds-border">
    <div
      className={cn('h-full rounded', accent ? 'bg-ds-coral' : 'bg-ds-ink-secondary')}
      style={{ width: `${pct}%` }}
    />
  </div>
)
const Frame = (p: {
  compact: boolean
  title: string
  sub: string
  stat: string
  statCls?: string
  pad?: string
  body: ReactNode
  footer: ReactNode
}) => (
  <div
    className={cn(
      'box-border flex min-h-0 flex-1 flex-col justify-between bg-ds-screen text-ds-ink',
      p.pad ?? (p.compact ? 'gap-3 p-4' : 'gap-3 p-5'),
    )}
  >
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <MetaStack
          title={p.title}
          sub={p.sub}
          titleCls={cn(
            'font-display leading-tight font-semibold text-ds-ink',
            p.compact ? 'text-lg' : 'text-xl',
          )}
          subCls="mt-0.5 text-ds-ink-muted"
        />
        <span
          className={cn(
            'font-mono text-xs font-medium tabular-nums',
            p.statCls ?? 'text-ds-ink-secondary',
          )}
        >
          {p.stat}
        </span>
      </div>
      {p.body}
    </div>
    {p.footer}
  </div>
)

type Props = {
  app: AppItem
  compact?: boolean
  url?: string
  state?: DemoState
  onStateChange?: (u: (prev: DemoState) => DemoState) => void
}
export function DemoAppCanvas({ app, compact = false, url, state, onStateChange }: Props) {
  const [localBySlug, setLocalBySlug] = useState<Record<string, DemoState>>({})
  const st = state ?? localBySlug[app.slug] ?? initialDemoState(app.slug)
  const update =
    onStateChange ??
    ((u: (prev: DemoState) => DemoState) =>
      setLocalBySlug((prev) => ({
        ...prev,
        [app.slug]: u(prev[app.slug] ?? initialDemoState(app.slug)),
      })))

  if (app.slug === 'neon-drift') {
    const { drift } = st
    const racing = drift.mode === 'race'
    const act = (next: DriftLapState) => () => {
      hapticSelection()
      if (url) void openExternalUrl(url)
      else update((s) => ({ ...s, drift: next }))
    }
    return (
      <Frame
        compact={compact}
        pad={compact ? 'gap-4 p-4' : 'gap-4 p-6'}
        title="Neon Drift"
        sub={
          drift.mode === 'garage' ? 'Midnight GT · Street Spec' : `Lap ${drift.lap} · Rain Circuit`
        }
        stat={racing ? '-0.42s' : '60 fps'}
        statCls={racing ? 'text-ds-coral' : 'text-ds-ink-secondary'}
        body={
          <div
            className={cn(
              'flex flex-col gap-3 rounded-xl border border-ds-border bg-ds-screen-card',
              compact ? 'p-3' : 'p-4',
            )}
          >
            <div className="flex items-baseline justify-between">
              <span className="text-xs text-ds-ink-muted">
                {racing ? 'Live split' : 'Best lap'}
              </span>
              <span
                className={cn(
                  'font-mono leading-none font-medium text-ds-ink tabular-nums',
                  compact ? 'text-[22px]' : 'text-[28px]',
                )}
              >
                {fmtLap(racing ? drift.bestMs + drift.deltaMs : drift.bestMs)}
              </span>
            </div>
            <div className="flex flex-col gap-2">
              {SECTORS.map(([label, time, rPct, iPct, accent]) => (
                <div key={label} className="flex flex-col gap-1">
                  <div className="flex justify-between text-[11px] text-ds-ink-muted tabular-nums">
                    <span>{label}</span>
                    <span className="font-mono">{time}</span>
                  </div>
                  <Bar pct={racing ? rPct : iPct} accent={accent} />
                </div>
              ))}
            </div>
          </div>
        }
        footer={
          <div className="flex flex-row gap-2">
            <button
              type="button"
              className={PRI_BTN}
              onClick={act(
                racing
                  ? { ...drift, mode: 'ready', lap: drift.lap + 1, bestMs: drift.bestMs - 180 }
                  : { ...drift, mode: 'race' },
              )}
            >
              {racing ? 'Finish lap' : 'Run ghost lap'}
            </button>
            <button
              type="button"
              className={SEC_BTN}
              onClick={act({ ...drift, mode: drift.mode === 'garage' ? 'ready' : 'garage' })}
            >
              {drift.mode === 'garage' ? 'Track' : 'Garage'}
            </button>
          </div>
        }
      />
    )
  }

  const isInbox = app.slug === 'inbox-zero'
  const { items, filter } = st
  const doneCount = items.filter((i) => i.done).length
  const remainingCount = items.length - doneCount
  const visible = items.filter((i) =>
    filter === 'open' ? !i.done : filter === 'done' ? i.done : true,
  )
  const nextUp = items.find((i) => !i.done)

  return (
    <Frame
      compact={compact}
      title={isInbox ? 'Inbox' : app.name}
      sub={
        isInbox ? `${remainingCount} to triage` : `${remainingCount} layers · ${doneCount} baked`
      }
      stat={`${doneCount}/${items.length}`}
      body={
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
                onClick={() => {
                  hapticSelection()
                  update((s) => ({
                    ...s,
                    items: s.items.map((it) =>
                      it.id === item.id ? { ...it, done: !it.done } : it,
                    ),
                  }))
                }}
                className={cn(ITEM_BTN, compact ? 'px-3 py-2' : 'p-3')}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      DOT,
                      item.done
                        ? 'border border-transparent bg-ds-inverse'
                        : 'border-[1.5px] border-ds-border-strong',
                    )}
                  >
                    {item.done ? <Glyph name="check" size={11} /> : null}
                  </span>
                  <MetaStack
                    title={item.title}
                    sub={item.meta}
                    titleCls={cn(
                      'wrap-anywhere text-[13px]',
                      item.done ? 'text-ds-ink-muted line-through' : 'text-ds-ink',
                    )}
                    subCls="text-[11px] text-ds-ink-muted tabular-nums"
                  />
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
                  'font-mono text-[28px] leading-none font-medium tabular-nums',
                  nextUp ? 'text-ds-ink' : 'text-ds-emerald',
                )}
              >
                {nextUp ? (isInbox ? `${remainingCount} open` : '60 fps') : 'Done'}
              </div>
              <div className="text-[13px] leading-[1.4] text-ds-ink-secondary">
                {nextUp
                  ? nextUp.title
                  : isInbox
                    ? 'Inbox zero reached'
                    : 'All 3D layers ready to share'}
              </div>
              <Bar pct={Math.round((doneCount / Math.max(1, items.length)) * 100)} />
            </div>
          ) : null}
        </div>
      }
      footer={
        <div className="flex justify-center pt-1">
          <div className="inline-flex items-center gap-1 rounded-[10px] border border-ds-border bg-ds-surface-2 p-1">
            {(['all', 'open', 'done'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  hapticSelection()
                  update((s) => ({ ...s, filter: tab }))
                }}
                className={cn(
                  BTN,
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
      }
    />
  )
}
