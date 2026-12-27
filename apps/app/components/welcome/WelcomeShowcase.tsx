import type { ReactNode } from 'react'
import { project } from '../../lib/features'
import { DisposablMark } from '../design/Brand'
import { MetaStack } from '../shared/SettingRow'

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

const SNOW = [
  ['Glass dome refraction', 'WebGPU · Astra 6.3', false],
  ['Swirling snow shaders', '60 fps · Shake', false],
  ['Gift reveal card', 'Ready', true],
] as const
const SCOUT = [
  ['Flights compared', 'Scout · Voice', 'Best $412'],
  ['Gift ideas ranked', 'Scout · Web', '6 picks'],
  ['Dinner booked', 'Scout · Calendar', 'Dec 24'],
] as const
const H1 =
  'm-0 px-6 text-center text-[28px] leading-[1.15] font-medium tracking-[-0.02em] text-foreground'

export const WelcomeBrandHeader = ({ className }: { className?: string }) => (
  <header className={className}>
    <div className="inline-flex flex-row items-center gap-2 text-base font-semibold text-foreground">
      <DisposablMark size={24} />
      <strong>{project.name}</strong>
    </div>
  </header>
)

export const WelcomeHeading = ({ maxW, children }: { maxW: string; children?: ReactNode }) => (
  <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-5">
    <h1 className={`${H1} ${maxW}`}>Build native apps from one prompt</h1>
    {children}
  </div>
)

export const WelcomeShowcaseCard = ({
  slide,
  compact = false,
}: {
  slide: ShowcaseSlide
  compact?: boolean
}) => (
  <div
    className={`box-border flex h-full w-full flex-col justify-between gap-4 bg-card text-left text-card-foreground ${compact ? 'p-4' : 'p-6'}`}
  >
    <div className="flex flex-row items-baseline justify-between gap-2">
      <MetaStack
        title={slide.name}
        sub={slide.prompt}
        titleCls={`${compact ? 'text-lg' : 'text-xl'} leading-tight font-semibold`}
        subCls="text-[13px]"
      />
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{slide.platforms}</span>
    </div>
    {slide.id === 'snowglobe-3d' ? (
      <div className="flex flex-1 flex-col justify-center gap-2">
        {SNOW.map(([title, meta, done]) => (
          <div
            key={title}
            className="flex flex-row items-center justify-between gap-2 rounded-[10px] bg-muted px-3 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-3.5 w-3.5 shrink-0 rounded-full ${done ? 'bg-brand' : 'border-[1.5px] border-input bg-transparent'}`}
              />
              <span
                className={`text-sm font-medium ${done ? 'text-muted-foreground line-through' : 'text-foreground'}`}
              >
                {title}
              </span>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">{meta}</span>
          </div>
        ))}
      </div>
    ) : slide.id === 'neon-drift' ? (
      <div className="flex flex-1 flex-col justify-center gap-4">
        <div className="flex items-baseline justify-between">
          <span className="text-[32px] leading-none font-medium text-foreground tabular-nums">
            01:12.40
          </span>
          <span className="text-[13px] font-medium text-brand">60 fps · 3D</span>
        </div>
        <div className="flex flex-row gap-2">
          {['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map((s, i) => (
            <div key={s} className="flex flex-1 flex-col items-center gap-1.5">
              <div
                className={`h-9 w-full rounded-lg ${i < 5 ? 'bg-brand opacity-90' : 'bg-muted'}`}
              />
              <span className="text-[11px] text-muted-foreground">{s}</span>
            </div>
          ))}
        </div>
      </div>
    ) : (
      <div className="flex flex-1 flex-col justify-center gap-2">
        <div className="flex items-baseline justify-between border-b border-border pb-2">
          <span className="text-[13px] text-muted-foreground">Holiday trip plan</span>
          <span className="text-[22px] font-medium text-foreground tabular-nums">3/3 done</span>
        </div>
        {SCOUT.map(([label, who, amount]) => (
          <div key={label} className="flex items-center justify-between py-1.5">
            <MetaStack title={label} sub={who} />
            <span className="text-sm font-medium text-foreground tabular-nums">{amount}</span>
          </div>
        ))}
      </div>
    )}
  </div>
)
