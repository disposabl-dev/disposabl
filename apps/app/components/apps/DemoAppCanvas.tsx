import { useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { Glyph } from '../design/Icons'

export type PreviewFrameMode = 'ios' | 'web' | 'both'

type ChefItem = { id: string; title: string; meta: string; done: boolean }

const CHEF_ITEMS: readonly ChefItem[] = [
  { id: 'c1', title: 'Garlic herb chicken', meta: '35m · Oven 400°F', done: false },
  { id: 'c2', title: 'Sourdough stuffing', meta: '25m · Prep', done: false },
  { id: 'c3', title: 'Charred broccolini', meta: '12m · Stovetop', done: false },
  { id: 'c4', title: 'Brown butter tart', meta: 'Ready', done: true },
]

const INBOX_ITEMS: readonly ChefItem[] = [
  { id: 'i1', title: 'App Store Connect · Build 42', meta: 'TestFlight Ready', done: false },
  { id: 'i2', title: 'Design review · Holiday kit', meta: '2m ago', done: false },
  { id: 'i3', title: 'Convex · Production deploy', meta: '14m ago', done: true },
]

/**
 * Interactive high-craft live preview for demo apps inside the machined iOS & Web frames.
 * Real user apps render their live deployed iframe / URL directly.
 */
export function DemoAppCanvas({
  app,
  compact = false,
  url,
}: {
  app: AppItem
  compact?: boolean
  url?: string
}) {
  const isDrift = app.slug === 'neon-drift'
  const isInbox = app.slug === 'inbox-zero'
  const [items, setItems] = useState<ChefItem[]>(() =>
    isInbox ? INBOX_ITEMS.map((x) => ({ ...x })) : CHEF_ITEMS.map((x) => ({ ...x })),
  )
  const [filter, setFilter] = useState<'all' | 'open' | 'done'>('all')

  const [driftMode, setDriftMode] = useState<'ready' | 'race' | 'garage'>('ready')

  if (isDrift) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          backgroundColor: 'var(--ds-screen)',
          color: 'var(--ds-ink)',
          padding: compact ? '22px 16px 18px' : '28px 24px 22px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          textAlign: 'center',
          gap: 14,
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
          <div
            style={{
              fontSize: 12,
              fontWeight: 620,
              letterSpacing: '-0.01em',
              color: 'var(--ds-coral)',
            }}
          >
            {driftMode === 'race'
              ? 'Lap 2 · 00:48.32'
              : driftMode === 'garage'
                ? 'Top lap · 01:12.40'
                : 'Midnight run'}
          </div>
          <div
            style={{
              fontFamily: 'var(--app-font-display)',
              fontSize: compact ? 20 : 25,
              fontWeight: 780,
              letterSpacing: '-0.03em',
              lineHeight: 1.08,
            }}
          >
            Neon Drift
          </div>
          <div
            style={{
              fontSize: compact ? 12 : 13,
              lineHeight: 1.45,
              color: 'var(--ds-ink-secondary)',
              maxWidth: 260,
            }}
          >
            {driftMode === 'race'
              ? 'Ghost pace ahead by 0.4s — tap boost on the final hairpin.'
              : driftMode === 'garage'
                ? 'Midnight GT · Street Spec · 3 unlocked tracks.'
                : 'Beat your ghost laps through rain-slick city streets at 60 FPS.'}
          </div>

          {/* Crisp Heat Meter Bars */}
          <div
            aria-hidden="true"
            style={{ display: 'flex', alignItems: 'flex-end', gap: 4, marginTop: 6 }}
          >
            {[8, 10, 12, 14, 16, 18, 14, 10].map((h, i) => (
              <span
                key={i}
                style={{
                  width: compact ? 10 : 14,
                  height: h,
                  borderRadius: 2,
                  backgroundColor:
                    i < (driftMode === 'race' ? 7 : 5)
                      ? 'var(--ds-coral)'
                      : 'var(--ds-border-strong)',
                }}
              />
            ))}
          </div>
        </div>

        <div
          style={{ width: '100%', maxWidth: 230, display: 'flex', flexDirection: 'column', gap: 7 }}
        >
          <button
            type="button"
            className="ds-btn"
            onClick={() => {
              hapticSelection()
              if (url) void openExternalUrl(url)
              else setDriftMode((m) => (m === 'race' ? 'ready' : 'race'))
            }}
            style={{
              width: '100%',
              minHeight: compact ? 34 : 38,
              borderRadius: 10,
              backgroundColor: 'var(--ds-inverse)',
              color: 'var(--ds-inverse-ink)',
              fontSize: 12.5,
              fontWeight: 650,
            }}
          >
            {driftMode === 'race' ? 'Reset lap' : 'Play as Guest'}
          </button>
          <button
            type="button"
            className="ds-btn"
            onClick={() => {
              hapticSelection()
              if (url) void openExternalUrl(url)
              else setDriftMode((m) => (m === 'garage' ? 'ready' : 'garage'))
            }}
            style={{
              width: '100%',
              minHeight: compact ? 32 : 36,
              borderRadius: 10,
              backgroundColor: 'var(--ds-screen-card)',
              border: '1px solid var(--ds-border-strong)',
              color: 'var(--ds-ink)',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {driftMode === 'garage' ? 'Back to race' : 'Garage & Leaderboard'}
          </button>
        </div>
      </div>
    )
  }

  const doneCount = items.filter((i) => i.done).length
  const visible = items.filter((i) =>
    filter === 'open' ? !i.done : filter === 'done' ? i.done : true,
  )
  const heading = isInbox ? 'Inbox' : app.name
  const subtitle = isInbox
    ? `${items.length - doneCount} to triage`
    : `${items.length - doneCount} cooking · ${doneCount} ready`

  const toggleItem = (id: string) => {
    hapticSelection()
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, done: !it.done } : it)))
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: 'var(--ds-screen)',
        color: 'var(--ds-ink)',
        padding: compact ? '16px 13px 12px' : '20px 20px 14px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 10,
        boxSizing: 'border-box',
        overflow: 'hidden',
      }}
    >
      <div
        style={{ display: 'flex', flexDirection: 'column', gap: compact ? 8 : 10, minHeight: 0 }}
      >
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
                fontSize: compact ? 17 : 20,
                fontWeight: 750,
                letterSpacing: '-0.03em',
                lineHeight: 1.15,
              }}
            >
              {heading}
            </div>
            <div style={{ fontSize: 11, color: 'var(--ds-ink-muted)', marginTop: 2 }}>
              {subtitle}
            </div>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 650,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--ds-ink-secondary)',
            }}
          >
            {doneCount}/{items.length}
          </span>
        </div>

        {/* Tactile Interactive Rows */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflow: 'hidden' }}>
          {visible.slice(0, compact ? 3 : 4).map((item) => (
            <button
              key={item.id}
              type="button"
              className="ds-btn"
              onClick={() => toggleItem(item.id)}
              style={{
                width: '100%',
                justifyContent: 'space-between',
                padding: compact ? '8px 10px' : '10px 12px',
                borderRadius: 11,
                backgroundColor: 'var(--ds-screen-card)',
                border: '1px solid var(--ds-border)',
                textAlign: 'left',
                gap: 9,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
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
                  {item.done ? <Glyph name="check" size={10} /> : null}
                </span>
                <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span
                    style={{
                      fontSize: compact ? 11.5 : 12.5,
                      fontWeight: 580,
                      color: item.done ? 'var(--ds-ink-muted)' : 'var(--ds-ink)',
                      textDecoration: item.done ? 'line-through' : 'none',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {item.title}
                  </span>
                  <span style={{ fontSize: 10, color: 'var(--ds-ink-muted)' }}>{item.meta}</span>
                </div>
              </div>
              <Glyph name="chevron-right" size={12} color="var(--ds-ink-muted)" />
            </button>
          ))}
        </div>
      </div>

      {/* Floating Bottom Control Pill (Machined Monochrome) */}
      <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 2 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            padding: 3,
            borderRadius: 999,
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
                  setFilter(tab)
                }}
                style={{
                  minHeight: 24,
                  padding: '0 10px',
                  borderRadius: 999,
                  backgroundColor: active ? 'var(--ds-inverse)' : 'transparent',
                  color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
                  fontSize: 10.5,
                  fontWeight: 620,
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
