import { platform } from 'one'
import { Glass } from 'one/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { useAppScheme } from '../../lib/useScheme'
import { cn, type HostProps } from '@disposabl/kit/client/ui/utils'
import { MaterialSurface } from './MaterialSurface'

const MARK_D =
  'M616 142h166v740H616v-76c-52 53-119 80-201 80-151 0-274-123-274-274s123-274 274-274c74 0 141 28 201 80V142ZM321 413h259a36 36 0 0 1 36 36v243a36 36 0 0 1-36 36H321a36 36 0 0 1-36-36V449a36 36 0 0 1 36-36Z'
const PALETTES =
  '#FF6B57,#C93828,#FFFDF9|#3B82F6,#1D4ED8,#FFFFFF|#10B981,#047857,#FFFFFF|#6366F1,#4338CA,#FFFFFF|#F59E0B,#B45309,#FFFDF9|#272C38,#11141C,#F8F5EF'.split(
    '|',
  )
const SHAPES = [
  'M32 16 48 44H16L32 16Z',
  'M32 14c1.6 9.6 8.4 16.4 18 18-9.6 1.6-16.4 8.4-18 18-1.6-9.6-8.4-16.4-18-18 9.6-1.6 16.4-8.4 18-18Z',
]
const SQ_A =
  'M20 16h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4ZM38 34h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4Z'
const SQ_B =
  'M38 16h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4ZM20 34h6a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-6a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4Z'
const WEB_GLASS = 'border border-input shadow-xs'
const TILE_CLS =
  'inline-flex shrink-0 items-center justify-center overflow-hidden border border-border'
const SPIN_CLS = 'absolute inset-0 animate-spin motion-reduce:animate-none'
const Svg = (p: { size: number; vb: string; cls: string; children: ReactNode }) => (
  <svg
    width={p.size}
    height={p.size}
    viewBox={p.vb}
    fill="none"
    aria-hidden="true"
    className={p.cls}
  >
    {p.children}
  </svg>
)

export function DisposablMark({ size = 26, dark }: { size?: number; dark?: boolean }) {
  const { value: scheme } = useAppScheme()
  const ink =
    platform === 'web' && dark === undefined
      ? 'currentColor'
      : (dark ?? scheme === 'dark')
        ? '#F8F5EF'
        : '#101A32'
  return (
    <Svg size={size} vb="65 115 800 800" cls="block shrink-0">
      <path fill={ink} fillRule="evenodd" d={MARK_D} />
      <path d="M285 489h331" stroke={ink} strokeWidth={24} />
      <circle cx={336} cy={451} r={12} fill={ink} />
      <circle cx={375} cy={451} r={12} fill={ink} opacity={0.42} />
      <path d="m378 574 154-64v205l-154-75V574Z" fill="#FF6B57" />
    </Svg>
  )
}

function SpinBrand({ size, mark, label }: { size: number; mark: number; label?: string }) {
  const { value: scheme } = useAppScheme()
  const thin = size >= 30
  const wrap = {
    role: label ? 'status' : undefined,
    'aria-label': label,
    'aria-hidden': label ? undefined : true,
  } as const
  return (
    <span
      {...wrap}
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <Svg size={size} vb="0 0 68 68" cls={SPIN_CLS}>
        <circle
          cx={34}
          cy={34}
          r={30}
          stroke="var(--foreground)"
          strokeOpacity={scheme === 'dark' ? 0.2 : 0.14}
          strokeWidth={thin ? 2.5 : 6}
        />
        <path
          d="M34 4 A30 30 0 0 1 64 34"
          stroke="var(--brand)"
          strokeWidth={thin ? 2.75 : 6.5}
          strokeLinecap="round"
        />
      </Svg>
      <DisposablMark size={mark} />
    </span>
  )
}

export const DisposablLoader = ({ label = 'Loading' }: { label?: string }) => (
  <SpinBrand size={68} mark={30} label={label} />
)
export const DisposablInlineLoader = () => <SpinBrand size={18} mark={10} />

type TileProps = { name: string; slug: string; iconUrl?: string | null; size?: number }
export function AppGlyphTile({ slug, iconUrl, size = 40 }: TileProps) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [iconUrl])

  const box = { width: size, height: size, borderRadius: Math.max(6, Math.round(size * 0.24)) }
  if (iconUrl && !failed)
    return (
      <img
        src={iconUrl}
        alt=""
        aria-hidden="true"
        onError={() => setFailed(true)}
        className="block shrink-0 border border-border object-cover"
        style={box}
      />
    )

  let hash = 0
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  const [bg, bgEnd, fg] = PALETTES[hash % PALETTES.length]!.split(',')
  const shape = SHAPES[hash % 3]
  return (
    <div aria-hidden="true" className={TILE_CLS} style={{ ...box, backgroundColor: bgEnd }}>
      <Svg size={size} vb="0 0 64 64" cls="block">
        <rect width={64} height={64} fill={bg} />
        <rect y={32} width={64} height={32} fill={bgEnd} fillOpacity={0.35} />
        {shape ? (
          <path d={shape} fill={fg} />
        ) : (
          <>
            <path d={SQ_A} fill={fg} />
            <path d={SQ_B} fill={fg} fillOpacity={0.65} />
          </>
        )}
      </Svg>
    </div>
  )
}

type GlassProps = {
  children: ReactNode
  className?: string
  style?: HostProps<'div'>['style']
  interactive?: boolean
  variant?: 'regular' | 'clear'
}
export function DsGlass({
  children,
  className,
  style,
  interactive = false,
  variant = 'regular',
}: GlassProps) {
  if (platform === 'android')
    return (
      <MaterialSurface level="high" className={className} style={style}>
        {children}
      </MaterialSurface>
    )
  if (platform === 'macos')
    return (
      <div
        className={cn('border border-ds-border-strong bg-ds-surface shadow-ds-sm', className)}
        style={style}
      >
        {children}
      </div>
    )
  return (
    <Glass
      variant={variant}
      interactive={interactive}
      tint={platform === 'web' ? 'var(--ds-glass-bg)' : undefined}
      className={cn(platform === 'web' && WEB_GLASS, className)}
      style={platform === 'web' ? { colorScheme: 'inherit', ...style } : style}
    >
      {children}
    </Glass>
  )
}
