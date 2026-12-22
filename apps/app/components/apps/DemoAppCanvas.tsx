import { useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'

export type PreviewFrameMode = 'ios' | 'web' | 'both'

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
    isInbox
      ? INITIAL_INBOX_ITEMS.map((x) => ({ ...x }))
      : INITIAL_SNOWGLOBE_ITEMS.map((x) => ({ ...x })),
  )
  const [localFilter, setLocalFilter] = useState<'all' | 'open' | 'done'>('all')
  const [localDrift, setLocalDrift] = useState<DriftLapState>(INITIAL_DRIFT_STATE)

  const items = controlledItems ?? localItems
  const filter = controlledFilter ?? localFilter
  const drift = controlledDrift ?? localDrift

  const updateDrift = (next: DriftLapState) => {
    if (onDriftChange) onDriftChange(next)
    else setLocalDrift(next)
  }

  const updateFilter = (next: 'all' | 'open' | 'done') => {
    if (onFilterChange) onFilterChange(next)
    else setLocalFilter(next)
  }

  const toggleItem = (id: string) => {
    hapticSelection()
    if (onToggleItem) {
      onToggleItem(id)
    } else {
      setLocalItems((prev) => prev.map((it) => (it.id === id ? { ...it, done: !it.done } : it)))
    }
  }

  if (isDrift) {
    const sectors = [
      { label: 'Sector 1', time: '00:22.18', pct: drift.mode === 'race' ? 100 : 88 },
      { label: 'Sector 2', time: '00:26.14', pct: drift.mode === 'race' ? 92 : 76 },
      { label: 'Sector 3', time: '00:24.08', pct: drift.mode === 'race' ? 78 : 64 },
    ]
    const currentMs = drift.mode === 'race' ? drift.bestMs + drift.deltaMs : drift.bestMs

    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          backgroundColor: 'var(--ds-screen)',
          color: 'var(--ds-ink)',
          padding: compact ? 16 : 24,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 16,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div>
              <div
                style={{
                  fontFamily: 'var(--app-font-display)',
                  fontSize: compact ? 18 : 20,
                  fontWeight: 600,
                  lineHeight: 1.2,
                }}
              >
                Neon Drift
              </div>
              <div style={{ fontSize: 12, color: 'var(--ds-ink-muted)', marginTop: 4 }}>
                {drift.mode === 'garage'
                  ? 'Midnight GT · Street Spec'
                  : `Lap ${drift.lap} · Rain Circuit`}
              </div>
            </div>
            <span
              style={{
                fontFamily: 'var(--app-font-mono)',
                fontSize: 12,
                fontWeight: 500,
                fontVariantNumeric: 'tabular-nums',
                color: drift.mode === 'race' ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)',
              }}
            >
              {drift.mode === 'race' ? '-0.42s' : '60 fps'}
            </span>
          </div>

          {/* Primary Telemetry Figure */}
          <div
            style={{
              padding: compact ? 12 : 16,
              borderRadius: 12,
              backgroundColor: 'var(--ds-screen-card)',
              border: '1px solid var(--ds-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div
              style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}
            >
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {drift.mode === 'race' ? 'Live split' : 'Best lap'}
              </span>
              <span
                style={{
                  fontFamily: 'var(--app-font-mono)',
                  fontSize: compact ? 22 : 28,
                  fontWeight: 500,
                  lineHeight: 1,
                  fontVariantNumeric: 'tabular-nums',
                  color: 'var(--ds-ink)',
                }}
              >
                {formatLapTime(currentMs)}
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {sectors.map((sec) => (
                <div key={sec.label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: 'var(--ds-ink-muted)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <span>{sec.label}</span>
                    <span style={{ fontFamily: 'var(--app-font-mono)' }}>{sec.time}</span>
                  </div>
                  <div
                    style={{
                      width: '100%',
                      height: 4,
                      borderRadius: 4,
                      backgroundColor: 'var(--ds-border)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${sec.pct}%`,
                        height: '100%',
                        borderRadius: 4,
                        backgroundColor:
                          sec.label === 'Sector 1' ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)',
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'row', gap: 8 }}>
          <button
            type="button"
            className="ds-btn"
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
            style={{
              flex: 1,
              minHeight: 36,
              borderRadius: 8,
              backgroundColor: 'var(--ds-inverse)',
              color: 'var(--ds-inverse-ink)',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            {drift.mode === 'race' ? 'Finish lap' : 'Run ghost lap'}
          </button>
          <button
            type="button"
            className="ds-btn"
            onClick={() => {
              hapticSelection()
              if (url) void openExternalUrl(url)
              else
                updateDrift({
                  ...drift,
                  mode: drift.mode === 'garage' ? 'ready' : 'garage',
                })
            }}
            style={{
              minHeight: 36,
              padding: '0 12px',
              borderRadius: 8,
              backgroundColor: 'var(--ds-screen-card)',
              border: '1px solid var(--ds-border-strong)',
              color: 'var(--ds-ink)',
              fontSize: 13,
              fontWeight: 500,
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
  const heading = isInbox ? 'Inbox' : app.name
  const subtitle = isInbox
    ? `${remainingCount} to triage`
    : `${remainingCount} layers · ${doneCount} baked`
  const nextUp = items.find((i) => !i.done)

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: 'var(--ds-screen)',
        color: 'var(--ds-ink)',
        padding: compact ? 16 : 20,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 12,
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0, flex: 1 }}>
        {/* Crisp Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div>
            <div
              style={{
                fontFamily: 'var(--app-font-display)',
                fontSize: compact ? 18 : 20,
                fontWeight: 600,
                lineHeight: 1.2,
              }}
            >
              {heading}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ds-ink-muted)', marginTop: 4 }}>
              {subtitle}
            </div>
          </div>
          <span
            style={{
              fontFamily: 'var(--app-font-mono)',
              fontSize: 12,
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--ds-ink-secondary)',
            }}
          >
            {doneCount}/{items.length}
          </span>
        </div>

        {/* Desktop Web splits checklist + live timer summary; Phone stays single-column */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: compact ? '1fr' : 'minmax(0, 1.35fr) minmax(0, 0.85fr)',
            gap: 12,
            minHeight: 0,
            alignItems: 'start',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflow: 'hidden' }}>
            {visible.slice(0, compact ? 3 : 4).map((item) => (
              <button
                key={item.id}
                type="button"
                className="ds-btn"
                onClick={() => toggleItem(item.id)}
                style={{
                  width: '100%',
                  justifyContent: 'space-between',
                  padding: compact ? '8px 12px' : '12px',
                  borderRadius: 10,
                  backgroundColor: 'var(--ds-screen-card)',
                  border: '1px solid var(--ds-border)',
                  textAlign: 'left',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 16,
                      height: 16,
                      borderRadius: 999,
                      flexShrink: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: item.done ? 'var(--ds-inverse)' : 'transparent',
                      border: item.done
                        ? '1px solid transparent'
                        : '1.5px solid var(--ds-border-strong)',
                      color: 'var(--ds-inverse-ink)',
                    }}
                  >
                    {item.done ? <Glyph name="check" size={11} /> : null}
                  </span>
                  <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: item.done ? 'var(--ds-ink-muted)' : 'var(--ds-ink)',
                        textDecoration: item.done ? 'line-through' : 'none',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {item.title}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: 'var(--ds-ink-muted)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {item.meta}
                    </span>
                  </div>
                </div>
                <Glyph name="chevron-right" size={12} color="var(--ds-ink-muted)" />
              </button>
            ))}
          </div>

          {!compact ? (
            <div
              style={{
                padding: 16,
                borderRadius: 12,
                backgroundColor: 'var(--ds-screen-card)',
                border: '1px solid var(--ds-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <span style={{ fontSize: 12, color: 'var(--ds-ink-muted)' }}>
                {nextUp ? (isInbox ? 'Next item' : '3D engine') : 'Status'}
              </span>
              <div
                style={{
                  fontFamily: 'var(--app-font-mono)',
                  fontSize: 28,
                  fontWeight: 500,
                  lineHeight: 1,
                  fontVariantNumeric: 'tabular-nums',
                  color: nextUp ? 'var(--ds-ink)' : 'var(--ds-emerald)',
                }}
              >
                {nextUp ? (isInbox ? `${remainingCount} open` : '60 fps') : 'Done'}
              </div>
              <div style={{ fontSize: 13, color: 'var(--ds-ink-secondary)', lineHeight: 1.4 }}>
                {nextUp ? nextUp.title : 'All 3D layers ready to share'}
              </div>
              <div
                style={{
                  width: '100%',
                  height: 4,
                  borderRadius: 4,
                  backgroundColor: 'var(--ds-border)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.round((doneCount / Math.max(1, items.length)) * 100)}%`,
                    height: '100%',
                    borderRadius: 4,
                    backgroundColor: 'var(--ds-coral)',
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom Filter Control (concentric 10px / 6px) */}
      <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 4 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: 4,
            borderRadius: 10,
            backgroundColor: 'var(--ds-surface-2)',
            border: '1px solid var(--ds-border)',
          }}
        >
          {(['all', 'open', 'done'] as const).map((tab) => {
            const active = filter === tab
            return (
              <button
                key={tab}
                type="button"
                className="ds-btn"
                onClick={() => {
                  hapticSelection()
                  updateFilter(tab)
                }}
                style={{
                  minHeight: 28,
                  padding: '0 12px',
                  borderRadius: 6,
                  backgroundColor: active ? 'var(--ds-inverse)' : 'transparent',
                  color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                  fontSize: 12,
                  fontWeight: 500,
                  textTransform: 'capitalize',
                }}
              >
                {tab}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
