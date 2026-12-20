import { platform } from 'one'
import { Glass } from 'one/ui'
import type { ComponentProps, ReactNode } from 'react'
import { MaterialSurface } from './MaterialSurface'
import { useAppScheme } from '../../lib/useScheme'

/**
 * Dual-polarity, background-less Disposabl vector mark.
 * Renders pure inverse ink (white on OLED dark, near-black on light) with a true
 * transparent even-odd window cutout so no background box ever appears.
 */
export function DisposablMark({ size = 26, dark }: { size?: number; dark?: boolean }) {
  const { value: scheme } = useAppScheme()
  const isDark = dark ?? scheme === 'dark'
  const ink =
    platform === 'web' && dark === undefined ? 'currentColor' : isDark ? '#F8F5EF' : '#101A32'

  return (
    <svg
      width={size}
      height={size}
      viewBox="65 115 800 800"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      <path
        fill={ink}
        fillRule="evenodd"
        d="M616 142h166v740H616v-76c-52 53-119 80-201 80-151 0-274-123-274-274s123-274 274-274c74 0 141 28 201 80V142ZM321 413h259a36 36 0 0 1 36 36v243a36 36 0 0 1-36 36H321a36 36 0 0 1-36-36V449a36 36 0 0 1 36-36Z"
      />
      <path d="M285 489h331" stroke={ink} strokeWidth={24} />
      <circle cx={336} cy={451} r={12} fill={ink} />
      <circle cx={375} cy={451} r={12} fill={ink} opacity={0.42} />
      <path d="m378 574 154-64v205l-154-75V574Z" fill="#FF6B57" />
    </svg>
  )
}

function SpinBrand({ size, mark, label }: { size: number; mark: number; label?: string }) {
  const { value: scheme } = useAppScheme()
  const trackColor = scheme === 'dark' ? 'rgba(248,245,239,0.2)' : 'rgba(16,26,50,0.14)'
  const thin = size >= 30
  return (
    <span
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{
        width: size,
        height: size,
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 68 68"
        fill="none"
        className="ds-spin"
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0 }}
      >
        <circle cx={34} cy={34} r={30} stroke={trackColor} strokeWidth={thin ? 2.5 : 6} />
        <path
          d="M34 4 A30 30 0 0 1 64 34"
          stroke="var(--ds-coral)"
          strokeWidth={thin ? 2.75 : 6.5}
          strokeLinecap="round"
        />
      </svg>
      <DisposablMark size={mark} />
    </span>
  )
}

export function DisposablLoader({ label = 'Loading' }: { label?: string }) {
  return <SpinBrand size={68} mark={30} label={label} />
}

export function DisposablInlineLoader() {
  return <SpinBrand size={18} mark={10} />
}

const TILE_PALETTES = [
  { bg: 'light-dark(#e9e5dc, #1b1d21)', fg: 'light-dark(#101a32, #f8f5ef)' },
  { bg: 'light-dark(#e4eae5, #16201b)', fg: 'light-dark(#143828, #d9efe3)' },
  { bg: 'light-dark(#efe3df, #241918)', fg: 'light-dark(#5f1d17, #f8dbd6)' },
  { bg: 'light-dark(#e4e8f0, #181e2a)', fg: 'light-dark(#1a2d52, #dce6f8)' },
  { bg: 'light-dark(#eee8da, #221e16)', fg: 'light-dark(#4e3610, #f4e6c4)' },
] as const

export function AppGlyphTile({
  name,
  slug,
  size = 40,
}: {
  name: string
  slug: string
  size?: number
}) {
  let hash = 0
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  const palette = TILE_PALETTES[hash % TILE_PALETTES.length]!
  const words = name.trim().split(/\s+/).filter(Boolean)
  const initials =
    words.length >= 2
      ? `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase()
      : (name.trim().slice(0, 2) || 'AP').toUpperCase()
  const radius = Math.max(6, Math.round(size * 0.25))
  const fontSize = Math.max(11, Math.round(size * 0.35))

  return (
    <div
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: palette.bg,
        color: palette.fg,
        border: '1px solid var(--ds-border)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        fontSize,
        fontWeight: 600,
        letterSpacing: 0,
      }}
    >
      {initials}
    </div>
  )
}

/**
 * Cross-platform floating chrome surface:
 * - iOS & macOS: genuine untinted Apple Liquid Glass (`UI.Glass`) with zero opaque fill override.
 * - Android: pure Material 3 Expressive tonal container (`Android.Color.dynamic.*`), ZERO glass, ZERO shadow.
 * - Web: translucent frosted surface synced to light/dark theme tokens.
 */
export function DsGlass({
  children,
  className,
  style,
  interactive = false,
  variant = 'regular',
}: {
  children: ReactNode
  className?: string
  style?: ComponentProps<'div'>['style']
  interactive?: boolean
  variant?: 'regular' | 'clear'
}) {
  if (platform === 'android') {
    return (
      <MaterialSurface level="high" className={className} style={style}>
        {children}
      </MaterialSurface>
    )
  }
  return (
    <Glass
      variant={variant}
      interactive={interactive}
      className={className}
      style={{
        colorScheme: 'inherit',
        ...(platform === 'web'
          ? {
              backgroundColor: 'var(--ds-glass-bg)',
              border: '1px solid var(--ds-border-strong)',
              boxShadow: 'var(--ds-shadow-sm)',
            }
          : null),
        ...style,
      }}
    >
      {children}
    </Glass>
  )
}
