export type ShowcaseSlide = {
  readonly id: 'pocket-chef' | 'habit-pulse' | 'trip-split'
  readonly name: string
  readonly prompt: string
  readonly platforms: string
}

export const SHOWCASE_SLIDES: readonly ShowcaseSlide[] = [
  {
    id: 'pocket-chef',
    name: 'Pocket Chef',
    prompt: 'Dinner timer & shared grocery list',
    platforms: 'Web · iOS · Android',
  },
  {
    id: 'habit-pulse',
    name: 'Habit Pulse',
    prompt: 'Daily streaks & check-ins',
    platforms: 'Web · iOS · Android',
  },
  {
    id: 'trip-split',
    name: 'Trip Split',
    prompt: 'Shared trip receipts & balances',
    platforms: 'Web · iOS · Mac',
  },
]

export function WelcomeShowcaseCard({
  slide,
  compact = false,
}: {
  slide: ShowcaseSlide
  compact?: boolean
}) {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        padding: compact ? 16 : 24,
        boxSizing: 'border-box',
        backgroundColor: 'var(--surface, var(--ds-surface))',
        color: 'var(--app-foreground, var(--ds-ink))',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 16,
        textAlign: 'left',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <span style={{ fontSize: compact ? 18 : 20, fontWeight: 600, lineHeight: 1.2 }}>
            {slide.name}
          </span>
          <span style={{ fontSize: 13, opacity: 0.65, lineHeight: 1.35 }}>{slide.prompt}</span>
        </div>
        <span
          style={{
            fontSize: 12,
            opacity: 0.55,
            fontVariantNumeric: 'tabular-nums',
            flexShrink: 0,
          }}
        >
          {slide.platforms}
        </span>
      </div>

      {slide.id === 'pocket-chef' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, justifyContent: 'center' }}>
          {[
            { title: 'Garlic herb chicken', meta: '35m · Oven 400°F', done: false },
            { title: 'Sourdough stuffing', meta: '25m · Prep', done: false },
            { title: 'Brown butter tart', meta: 'Ready', done: true },
          ].map((row) => (
            <div
              key={row.title}
              style={{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '10px 12px',
                borderRadius: 10,
                backgroundColor: 'var(--bubble, var(--ds-surface-2))',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 999,
                    backgroundColor: row.done ? 'var(--accent-cta, var(--ds-coral))' : 'transparent',
                    border: row.done ? '0' : '1.5px solid var(--separator, var(--ds-border-strong))',
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 500,
                    opacity: row.done ? 0.5 : 1,
                    textDecoration: row.done ? 'line-through' : 'none',
                  }}
                >
                  {row.title}
                </span>
              </div>
              <span style={{ fontSize: 12, opacity: 0.6, fontVariantNumeric: 'tabular-nums' }}>
                {row.meta}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {slide.id === 'habit-pulse' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: 1, justifyContent: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 32, fontWeight: 500, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>
              14 days
            </span>
            <span style={{ fontSize: 13, color: 'var(--accent-cta, var(--ds-coral))', fontWeight: 500 }}>
              4 of 4 today
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'row', gap: 8 }}>
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((day, idx) => (
              <div
                key={`${day}-${idx}`}
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <div
                  style={{
                    width: '100%',
                    height: 36,
                    borderRadius: 8,
                    backgroundColor:
                      idx < 5
                        ? 'var(--accent-cta, var(--ds-coral))'
                        : 'var(--bubble, var(--ds-surface-2))',
                    opacity: idx < 5 ? 0.9 : 1,
                  }}
                />
                <span style={{ fontSize: 11, opacity: 0.6 }}>{day}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {slide.id === 'trip-split' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, justifyContent: 'center' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              paddingBottom: 8,
              borderBottom: '1px solid var(--separator, var(--ds-border))',
            }}
          >
            <span style={{ fontSize: 13, opacity: 0.65 }}>Kyoto weekend</span>
            <span style={{ fontSize: 22, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
              $412.00
            </span>
          </div>
          {[
            { label: 'Ramen dinner', who: 'Paid by Maya', amount: '$86.40' },
            { label: 'Train passes', who: 'Paid by Alex', amount: '$194.00' },
            { label: 'Coffee & pastry', who: 'Paid by You', amount: '$31.60' },
          ].map((entry) => (
            <div
              key={entry.label}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 0',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 14, fontWeight: 500 }}>{entry.label}</span>
                <span style={{ fontSize: 12, opacity: 0.6 }}>{entry.who}</span>
              </div>
              <span style={{ fontSize: 14, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>
                {entry.amount}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
