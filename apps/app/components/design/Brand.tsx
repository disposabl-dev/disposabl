import { platform } from 'one'
import { Glass } from 'one/ui'
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { resolveAppIconDesign, type AppIconMotif } from '../../lib/appIcon'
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

function AppIconMotifGlyph({
  motif,
  fg,
  accent,
}: {
  motif: AppIconMotif
  fg: string
  accent: string
}) {
  switch (motif) {
    case 'cloche':
      return (
        <>
          <circle cx={32} cy={18} r={3} fill={accent} />
          <path d="M16 39a16 16 0 0 1 32 0H16Z" fill={fg} />
          <rect x={13} y={42} width={38} height={4.5} rx={2.25} fill={accent} />
        </>
      )
    case 'chevron':
      return (
        <>
          <path d="M18 44 32 18l14 26-14-7-14 7Z" fill={fg} />
          <path d="M24.5 46.5 32 34l7.5 12.5-7.5-3.2-7.5 3.2Z" fill={accent} />
        </>
      )
    case 'envelope':
      return (
        <>
          <rect x={14} y={19} width={36} height={26} rx={5.5} fill={fg} />
          <path
            d="M17.5 23.5 32 34.5l14.5-11"
            stroke={accent}
            strokeWidth={3.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <circle cx={46} cy={20} r={4.5} fill={accent} />
        </>
      )
    case 'compass':
      return (
        <>
          <circle cx={32} cy={32} r={17} stroke={accent} strokeWidth={3} fill="none" />
          <path d="M39.5 24.5 35 35l-10.5 4.5L29 29l10.5-4.5Z" fill={fg} />
          <circle cx={32} cy={32} r={2.4} fill={accent} />
        </>
      )
    case 'layers':
      return (
        <>
          <path d="M32 16 48 25 32 34 16 25 32 16Z" fill={fg} />
          <path
            d="M16 33.5 32 42.5 48 33.5"
            stroke={accent}
            strokeWidth={3.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <path
            d="M16 41.5 32 50.5 48 41.5"
            stroke={fg}
            strokeOpacity={0.72}
            strokeWidth={3.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      )
    case 'spark':
      return (
        <>
          <path
            d="M32 13c1.6 10.2 8.8 17.4 19 19-10.2 1.6-17.4 8.8-19 19-1.6-10.2-8.8-17.4-19-19 10.2-1.6 17.4-8.8 19-19Z"
            fill={fg}
          />
          <circle cx={46.5} cy={17.5} r={3.2} fill={accent} />
        </>
      )
    case 'orbit':
      return (
        <>
          <ellipse
            cx={32}
            cy={32}
            rx={19}
            ry={9.5}
            transform="rotate(-28 32 32)"
            stroke={accent}
            strokeWidth={3.2}
            fill="none"
          />
          <circle cx={32} cy={32} r={8.5} fill={fg} />
          <circle cx={46} cy={23} r={3.4} fill={fg} />
        </>
      )
    case 'wave':
      return (
        <>
          <path
            d="M14 33c4.5-8 9.5-8 14 0s9.5 8 14 0 5.5-5 8-2"
            stroke={fg}
            strokeWidth={4.4}
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M14 43c4.5-6 9.5-6 14 0s9.5 6 14 0 5.5-4 8-1.5"
            stroke={accent}
            strokeWidth={3.4}
            strokeLinecap="round"
            fill="none"
          />
          <circle cx={24} cy={21} r={3.5} fill={accent} />
        </>
      )
    case 'aperture':
      return (
        <>
          <circle cx={32} cy={32} r={16.5} stroke={fg} strokeWidth={3.4} fill="none" />
          <circle cx={32} cy={32} r={7} fill={accent} />
          <path
            d="M32 15.5 39 28M46.3 23.8 39 36.2M46.3 40.2 32 40.2M32 48.5 25 36M17.7 40.2 25 27.8M17.7 23.8 32 23.8"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
          />
        </>
      )
    case 'prism':
    default:
      return (
        <>
          <path d="M32 14 49 44H15L32 14Z" fill={fg} />
          <path d="M32 14 49 44H32V14Z" fill={accent} fillOpacity={0.55} />
        </>
      )
  }
}

export function AppGlyphTile({
  name,
  slug,
  iconUrl,
  size = 40,
  variantOffset = 0,
}: {
  name: string
  slug: string
  iconUrl?: string | null
  size?: number
  variantOffset?: number
}) {
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => {
    setImgFailed(false)
  }, [iconUrl])

  const radius = Math.max(6, Math.round(size * 0.24))
  if (iconUrl && !imgFailed) {
    return (
      <img
        src={iconUrl}
        alt=""
        aria-hidden="true"
        onError={() => setImgFailed(true)}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          objectFit: 'cover',
          flexShrink: 0,
          display: 'block',
          border: '1px solid var(--ds-border)',
          backgroundColor: 'var(--ds-surface-2)',
        }}
      />
    )
  }

  const { palette, motif, gradientId } = resolveAppIconDesign(name, slug, variantOffset)

  return (
    <div
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        backgroundColor: palette.bgEnd,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        style={{ width: size, height: size, display: 'block' }}
      >
        <defs>
          <linearGradient
            id={gradientId}
            x1={8}
            y1={6}
            x2={56}
            y2={58}
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor={palette.bgStart} />
            <stop offset="100%" stopColor={palette.bgEnd} />
          </linearGradient>
        </defs>
        <rect width={64} height={64} fill={`url(#${gradientId})`} />
        <AppIconMotifGlyph motif={motif} fg={palette.fg} accent={palette.accent} />
      </svg>
    </div>
  )
}

export const AppIconTile = AppGlyphTile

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
