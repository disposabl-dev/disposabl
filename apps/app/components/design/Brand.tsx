import { One } from 'one'
import * as UI from 'one/ui'
import type { ComponentProps, ReactNode } from 'react'

/**
 * Exact dual-polarity Disposabl Mark from disposabl-exact's
 * disposabl-light.svg & disposabl-dark.svg (portable inline SVG).
 */
export function DisposablMark({ size = 26, dark }: { size?: number; dark?: boolean }) {
  const ink = dark === undefined ? 'light-dark(#101A32, #F8F5EF)' : dark ? '#F8F5EF' : '#101A32'
  const windowBg =
    dark === undefined ? 'light-dark(#F8F5EF, #101A32)' : dark ? '#101A32' : '#F8F5EF'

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
        d="M616 142h166v740H616v-76c-52 53-119 80-201 80-151 0-274-123-274-274s123-274 274-274c74 0 141 28 201 80V142Zm-183 362c-61 0-110 49-110 109s49 109 110 109 110-49 110-109-49-109-110-109Z"
      />
      <rect x={285} y={413} width={331} height={315} rx={36} fill={windowBg} />
      <path d="M285 489h331" stroke={ink} strokeWidth={24} />
      <circle cx={336} cy={451} r={12} fill={ink} />
      <circle cx={375} cy={451} r={12} fill={ink} opacity={0.42} />
      <path d="m378 574 154-64v205l-154-75V574Z" fill="#FF6B57" />
    </svg>
  )
}

function SpinBrand({ size, mark, label }: { size: number; mark: number; label?: string }) {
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
        <circle
          cx={34}
          cy={34}
          r={30}
          stroke="light-dark(rgba(16,26,50,0.14), rgba(248,245,239,0.2))"
          strokeWidth={thin ? 2.5 : 6}
        />
        <path
          d="M34 4 A30 30 0 0 1 64 34"
          stroke="#FF6B57"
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
  { bg: '#132038', fg: '#f8f5ef', accent: '#ff6b57' },
  { bg: '#163529', fg: '#ecfdf5', accent: '#34d399' },
  { bg: '#3b1d16', fg: '#fff5f2', accent: '#ff8a65' },
  { bg: '#1e2540', fg: '#eff6ff', accent: '#60a5fa' },
  { bg: '#2f2414', fg: '#fefce8', accent: '#fbbf24' },
  { bg: '#271a38', fg: '#faf5ff', accent: '#c084fc' },
] as const

export function AppGlyphTile({
  name,
  slug,
  size = 42,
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
  const radius = Math.round(size * 0.27)
  const fontSize = Math.max(11, Math.round(size * 0.36))

  return (
    <div
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: palette.bg,
        backgroundImage: `linear-gradient(135deg, ${palette.bg} 0%, ${palette.bg} 56%, ${palette.accent}55 100%)`,
        color: palette.fg,
        border: '1px solid rgba(255, 255, 255, 0.14)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        fontSize,
        fontWeight: 750,
        letterSpacing: '-0.03em',
      }}
    >
      {initials}
    </div>
  )
}

/**
 * Cross-platform glass surface that enforces `colorScheme: 'inherit'` so
 * Web Light/Dark overrides stay synced inside UI.Glass, and uses crisp
 * Material 3 tonal fill on Android (zero glass shadows per brand law).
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
  if (One.platform === 'android') {
    return (
      <div
        className={className}
        style={{
          backgroundColor: 'var(--ds-surface-m3)',
          boxShadow: 'none',
          ...style,
        }}
      >
        {children}
      </div>
    )
  }
  return (
    <UI.Glass
      variant={variant}
      interactive={interactive}
      className={className}
      style={{
        colorScheme: 'inherit',
        backgroundColor: 'var(--ds-glass-bg)',
        ...style,
      }}
    >
      {children}
    </UI.Glass>
  )
}
