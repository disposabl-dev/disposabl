export type ShowcaseSlide = {
  readonly id: 'snowglobe-3d' | 'neon-drift' | 'scout-agent'
  readonly name: string
  readonly prompt: string
  readonly platforms: string
}

export const SHOWCASE_SLIDES: readonly ShowcaseSlide[] = [
  {
    id: 'snowglobe-3d',
    name: 'SnowGlobe 3D',
    prompt: '3D Christmas snow globe · Astra 6.3',
    platforms: 'Web · iOS · Android',
  },
  {
    id: 'neon-drift',
    name: 'Neon Drift',
    prompt: '3D Tokyo drift racer · Opus 5.6',
    platforms: 'Web · iOS · Android',
  },
  {
    id: 'scout-agent',
    name: 'Scout',
    prompt: 'Voice & spatial AI agent',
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
      className={`box-border flex h-full w-full flex-col justify-between gap-4 bg-card text-left text-card-foreground ${
        compact ? 'p-4' : 'p-6'
      }`}
    >
      <div className="flex flex-row items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className={`${compact ? 'text-lg' : 'text-xl'} leading-tight font-semibold`}>
            {slide.name}
          </span>
          <span className="text-[13px] leading-snug text-muted-foreground">{slide.prompt}</span>
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {slide.platforms}
        </span>
      </div>

      {slide.id === 'snowglobe-3d' ? (
        <div className="flex flex-1 flex-col justify-center gap-2">
          {[
            { title: 'Glass dome refraction', meta: 'WebGPU · Astra 6.3', done: false },
            { title: 'Swirling snow shaders', meta: '60 fps · Shake', done: false },
            { title: 'Gift reveal card', meta: 'Ready', done: true },
          ].map((row) => (
            <div
              key={row.title}
              className="flex flex-row items-center justify-between gap-2 rounded-[10px] bg-muted px-3 py-2.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 shrink-0 rounded-full ${
                    row.done ? 'bg-brand' : 'border-[1.5px] border-input bg-transparent'
                  }`}
                />
                <span
                  className={`text-sm font-medium ${
                    row.done ? 'text-muted-foreground line-through' : 'text-foreground'
                  }`}
                >
                  {row.title}
                </span>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">{row.meta}</span>
            </div>
          ))}
        </div>
      ) : null}

      {slide.id === 'neon-drift' ? (
        <div className="flex flex-1 flex-col justify-center gap-4">
          <div className="flex items-baseline justify-between">
            <span className="text-[32px] leading-none font-medium text-foreground tabular-nums">
              01:12.40
            </span>
            <span className="text-[13px] font-medium text-brand">60 fps · 3D</span>
          </div>
          <div className="flex flex-row gap-2">
            {['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((day, idx) => (
              <div key={`${day}-${idx}`} className="flex flex-1 flex-col items-center gap-1.5">
                <div
                  className={`h-9 w-full rounded-lg ${
                    idx < 5 ? 'bg-brand opacity-90' : 'bg-muted'
                  }`}
                />
                <span className="text-[11px] text-muted-foreground">{day}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {slide.id === 'scout-agent' ? (
        <div className="flex flex-1 flex-col justify-center gap-2">
          <div className="flex items-baseline justify-between border-b border-border pb-2">
            <span className="text-[13px] text-muted-foreground">Holiday trip plan</span>
            <span className="text-[22px] font-medium text-foreground tabular-nums">3/3 done</span>
          </div>
          {[
            { label: 'Flights compared', who: 'Scout · Voice', amount: 'Best $412' },
            { label: 'Gift ideas ranked', who: 'Scout · Web', amount: '6 picks' },
            { label: 'Dinner booked', who: 'Scout · Calendar', amount: 'Dec 24' },
          ].map((entry) => (
            <div key={entry.label} className="flex items-center justify-between py-1.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{entry.label}</span>
                <span className="text-xs text-muted-foreground">{entry.who}</span>
              </div>
              <span className="text-sm font-medium text-foreground tabular-nums">
                {entry.amount}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
