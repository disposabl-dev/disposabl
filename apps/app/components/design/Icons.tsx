import type { DeploymentStatus, DeploymentType, PlatformKey } from '../../lib/types'

export type GlyphName =
  | 'home'
  | 'chat'
  | 'apps'
  | 'guides'
  | 'sparkle'
  | 'plus'
  | 'send'
  | 'mic'
  | 'stop'
  | 'steer'
  | 'history'
  | 'attach'
  | 'copy'
  | 'check'
  | 'close'
  | 'search'
  | 'settings'
  | 'share'
  | 'external'
  | 'split'
  | 'split-v'
  | 'expand'
  | 'back'
  | 'chevron-right'
  | 'chevron-down'
  | 'more'
  | 'trash'
  | 'lock'
  | 'plug'
  | 'github'
  | 'convex'
  | 'qr'
  | 'sun'
  | 'moon'
  | 'refresh'
  | 'play'
  | 'pause'
  | 'branch'
  | 'bolt'
  | 'box'
  | 'download'
  | 'laptop'
  | 'phone'
  | 'code'
  | 'terminal'
  | 'meal'
  | 'flame'
  | 'receipt'
  | 'palette'
  | 'sidebar'
  | 'arrow-down'
  | 'info'
  | 'alert'
  | 'clock'

export function Glyph({
  name,
  size = 18,
  filled = false,
  color,
}: {
  name: GlyphName
  size?: number
  filled?: boolean
  color?: string
}) {
  const stroke = color ?? 'currentColor'
  const shared = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none' as const,
    stroke,
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    style: { flexShrink: 0, display: 'block' as const },
  }
  const fillTint = filled ? stroke : 'none'
  const fillOp = filled ? 0.16 : 0

  switch (name) {
    case 'home':
      return (
        <svg {...shared}>
          <path
            d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1v-9.5Z"
            fill={fillTint}
            fillOpacity={fillOp}
          />
        </svg>
      )
    case 'chat':
      return (
        <svg {...shared}>
          <path
            d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.3A8.5 8.5 0 1 1 21 11.5Z"
            fill={fillTint}
            fillOpacity={fillOp}
          />
          <path
            d="M12 8.2 12.9 10.6 15.3 11.5 12.9 12.4 12 14.8 11.1 12.4 8.7 11.5 11.1 10.6Z"
            fill={stroke}
            stroke="none"
          />
        </svg>
      )
    case 'apps':
      return (
        <svg {...shared}>
          <rect x={3.5} y={3.5} width={7} height={7} rx={2} fill={fillTint} fillOpacity={fillOp} />
          <rect x={13.5} y={3.5} width={7} height={7} rx={2} fill={fillTint} fillOpacity={fillOp} />
          <rect x={3.5} y={13.5} width={7} height={7} rx={2} fill={fillTint} fillOpacity={fillOp} />
          <rect
            x={13.5}
            y={13.5}
            width={7}
            height={7}
            rx={2}
            fill={fillTint}
            fillOpacity={fillOp}
          />
        </svg>
      )
    case 'guides':
      return (
        <svg {...shared}>
          <circle cx={12} cy={12} r={9} fill={fillTint} fillOpacity={fillOp} />
          <path d="M10 8.5 16 12l-6 3.5V8.5Z" fill={stroke} stroke="none" />
        </svg>
      )
    case 'sparkle':
      return (
        <svg {...shared}>
          <path
            d="M12 2.5 14.4 9.6 21.5 12 14.4 14.4 12 21.5 9.6 14.4 2.5 12 9.6 9.6Z"
            fill={stroke}
            fillOpacity={filled ? 1 : 0.18}
          />
        </svg>
      )
    case 'plus':
      return (
        <svg {...shared}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      )
    case 'send':
      return (
        <svg {...shared}>
          <path d="M12 19V5M6 11l6-6 6 6" strokeWidth={2.1} />
        </svg>
      )
    case 'mic':
      return (
        <svg {...shared}>
          <rect x={9} y={3} width={6} height={11} rx={3} fill={fillTint} fillOpacity={fillOp} />
          <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0" />
          <path d="M12 17v4M8.5 21h7" />
        </svg>
      )
    case 'stop':
      return (
        <svg {...shared}>
          <rect x={6.5} y={6.5} width={11} height={11} rx={2.5} fill={stroke} stroke="none" />
        </svg>
      )
    case 'steer':
      return (
        <svg {...shared}>
          <path d="M7 18V9a4 4 0 0 1 4-4h7M14 2l4 3-4 3" />
        </svg>
      )
    case 'history':
      return (
        <svg {...shared}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5M12 7v5l3 2" />
        </svg>
      )
    case 'attach':
      return (
        <svg {...shared}>
          <path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 1 1 5.7 5.7l-9.2 9.2a2 2 0 1 1-2.8-2.8l8.5-8.5" />
        </svg>
      )
    case 'copy':
      return (
        <svg {...shared}>
          <rect x={9} y={9} width={11} height={11} rx={2.5} />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )
    case 'check':
      return (
        <svg {...shared}>
          <path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth={2.2} />
        </svg>
      )
    case 'close':
      return (
        <svg {...shared}>
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      )
    case 'search':
      return (
        <svg {...shared}>
          <circle cx={11} cy={11} r={7} />
          <path d="m20 20-3.8-3.8" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...shared}>
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
          <circle cx={16} cy={7} r={2.2} />
          <circle cx={10} cy={17} r={2.2} />
        </svg>
      )
    case 'share':
      return (
        <svg {...shared}>
          <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
          <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
        </svg>
      )
    case 'external':
      return (
        <svg {...shared}>
          <path d="M7 17 17 7M9 7h8v8" />
        </svg>
      )
    case 'split':
      return (
        <svg {...shared}>
          <rect x={3} y={4} width={18} height={16} rx={3} />
          <path d="M12 4v16" />
          {filled ? (
            <rect
              x={12}
              y={4}
              width={9}
              height={16}
              rx={2}
              fill={stroke}
              fillOpacity={0.22}
              stroke="none"
            />
          ) : null}
        </svg>
      )
    case 'split-v':
      return (
        <svg {...shared}>
          <rect x={3} y={4} width={18} height={16} rx={3} />
          <path d="M3 12h18" />
        </svg>
      )
    case 'expand':
      return (
        <svg {...shared}>
          <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
        </svg>
      )
    case 'back':
      return (
        <svg {...shared}>
          <path d="m15 18-6-6 6-6" />
        </svg>
      )
    case 'chevron-right':
      return (
        <svg {...shared}>
          <path d="m9 6 6 6-6 6" />
        </svg>
      )
    case 'chevron-down':
      return (
        <svg {...shared}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      )
    case 'more':
      return (
        <svg {...shared} fill={stroke} stroke="none">
          <circle cx={6} cy={12} r={1.6} />
          <circle cx={12} cy={12} r={1.6} />
          <circle cx={18} cy={12} r={1.6} />
        </svg>
      )
    case 'trash':
      return (
        <svg {...shared}>
          <path d="M3 6h18M8 6V4h8v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6" />
        </svg>
      )
    case 'lock':
      return (
        <svg {...shared}>
          <rect x={5} y={11} width={14} height={10} rx={2.5} />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      )
    case 'plug':
      return (
        <svg {...shared}>
          <path d="M12 22v-5M9 8V2M15 8V2M7 8h10v3a5 5 0 0 1-10 0V8Z" />
        </svg>
      )
    case 'github':
      return (
        <svg {...shared} fill={stroke} stroke="none">
          <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.35 9.35 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z" />
        </svg>
      )
    case 'convex':
      return (
        <svg {...shared}>
          <path
            d="M12 3a9 9 0 0 1 8 4.8l-3.6 2.1A5 5 0 0 0 12 7a5 5 0 0 0-4.9 4.1L3.1 10A9 9 0 0 1 12 3Z"
            fill={stroke}
            stroke="none"
          />
          <path
            d="M20.9 14A9 9 0 0 1 12 21a9 9 0 0 1-8-4.8l3.6-2.1A5 5 0 0 0 12 17a5 5 0 0 0 4.9-4.1l4 1.1Z"
            fill={stroke}
            fillOpacity={0.7}
            stroke="none"
          />
        </svg>
      )
    case 'qr':
      return (
        <svg {...shared}>
          <rect x={3} y={3} width={7} height={7} rx={1.5} />
          <rect x={14} y={3} width={7} height={7} rx={1.5} />
          <rect x={3} y={14} width={7} height={7} rx={1.5} />
          <path d="M14 14h3v3h-3zM19 14h2v2M14 19h2v2M19 19h2v2" />
        </svg>
      )
    case 'sun':
      return (
        <svg {...shared}>
          <circle cx={12} cy={12} r={4} />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      )
    case 'moon':
      return (
        <svg {...shared}>
          <path d="M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z" />
        </svg>
      )
    case 'refresh':
      return (
        <svg {...shared}>
          <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      )
    case 'play':
      return (
        <svg {...shared} fill={stroke} stroke="none">
          <path d="M7 5.5 19 12 7 18.5V5.5Z" />
        </svg>
      )
    case 'pause':
      return (
        <svg {...shared} fill={stroke} stroke="none">
          <rect x={6} y={5} width={4} height={14} rx={1.5} />
          <rect x={14} y={5} width={4} height={14} rx={1.5} />
        </svg>
      )
    case 'branch':
      return (
        <svg {...shared}>
          <circle cx={6} cy={6} r={2.5} />
          <circle cx={18} cy={6} r={2.5} />
          <circle cx={6} cy={18} r={2.5} />
          <path d="M6 8.5v7M18 8.5c0 4-3 5.5-12 5.5" />
        </svg>
      )
    case 'bolt':
      return (
        <svg {...shared}>
          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" fill={stroke} fillOpacity={0.22} />
        </svg>
      )
    case 'box':
      return (
        <svg {...shared}>
          <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
          <path d="m4 7.5 8 4.5 8-4.5M12 12v9" />
        </svg>
      )
    case 'download':
      return (
        <svg {...shared}>
          <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5M5 20h14" />
        </svg>
      )
    case 'laptop':
      return (
        <svg {...shared}>
          <rect x={4} y={5} width={16} height={11} rx={2} />
          <path d="M2 19h20" />
        </svg>
      )
    case 'phone':
      return (
        <svg {...shared}>
          <rect x={6} y={2.5} width={12} height={19} rx={3} />
          <path d="M10 18h4" />
        </svg>
      )
    case 'code':
      return (
        <svg {...shared}>
          <path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" />
        </svg>
      )
    case 'terminal':
      return (
        <svg {...shared}>
          <rect x={3} y={5} width={18} height={14} rx={2.5} />
          <path d="m7 9 3 3-3 3M13 15h4" />
        </svg>
      )
    case 'meal':
      return (
        <svg {...shared}>
          <path d="M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3v18M17 3c2.5 1.5 3.5 4.5 3.5 7H17" />
        </svg>
      )
    case 'flame':
      return (
        <svg {...shared}>
          <path
            d="M12 3c2.5 3 6 5.8 6 10a6 6 0 1 1-12 0c0-2.1.9-4 2.2-5.4.2 1.7 1.3 2.6 2.3 2.9-.5-2.6.2-5.2 1.5-7.5Z"
            fill={stroke}
            fillOpacity={0.16}
          />
        </svg>
      )
    case 'receipt':
      return (
        <svg {...shared}>
          <path d="M5 3h14v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21V3Z" />
          <path d="M8.5 8.5h7M8.5 12.5h5" />
        </svg>
      )
    case 'palette':
      return (
        <svg {...shared}>
          <path d="M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4.5A4.5 4.5 0 0 0 21 7.5 4.5 4.5 0 0 0 16.5 3H12Z" />
          <circle cx={7.5} cy={10.5} r={1} fill={stroke} />
          <circle cx={10.5} cy={7} r={1} fill={stroke} />
        </svg>
      )
    case 'sidebar':
      return (
        <svg {...shared}>
          <rect x={3} y={4} width={18} height={16} rx={3} />
          <path d="M9 4v16" />
        </svg>
      )
    case 'arrow-down':
      return (
        <svg {...shared}>
          <path d="M12 5v14M6 13l6 6 6-6" />
        </svg>
      )
    case 'info':
      return (
        <svg {...shared}>
          <circle cx={12} cy={12} r={9} />
          <path d="M12 11v5M12 8h.01" />
        </svg>
      )
    case 'alert':
      return (
        <svg {...shared}>
          <circle cx={12} cy={12} r={9} />
          <path d="M12 8v4.5M12 16h.01" />
        </svg>
      )
    case 'clock':
      return (
        <svg {...shared}>
          <circle cx={12} cy={12} r={9} />
          <path d="M12 7v5l3.5 2" />
        </svg>
      )
  }
}

export function PlatformIcon({
  platform,
  size = 16,
}: {
  platform: PlatformKey | 'google-play' | 'testflight' | 'windows' | 'linux' | 'qr'
  size?: number
}) {
  const shared = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    'aria-hidden': true as const,
    style: { flexShrink: 0, display: 'block' as const },
  }

  switch (platform) {
    case 'web':
      return (
        <svg
          {...shared}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ ...shared.style, color: 'light-dark(#0284c7, #38bdf8)' }}
        >
          <circle cx={12} cy={12} r={9.2} />
          <ellipse cx={12} cy={12} rx={4.1} ry={9.2} />
          <path d="M3.4 9h17.2M3.4 15h17.2" />
        </svg>
      )
    case 'ios':
      return (
        <svg {...shared} fill="currentColor" style={{ ...shared.style, color: 'var(--ds-ink)' }}>
          <path d="M12.129 7.662c-0.806 0 -2.053 -0.916 -3.366 -0.884 -1.734 0.023 -3.324 1.006 -4.217 2.562 -1.799 3.124 -0.464 7.738 1.291 10.277 0.861 1.236 1.877 2.626 3.223 2.583 1.292 -0.055 1.776 -0.839 3.345 -0.839 1.556 0 1.998 0.839 3.366 0.806 1.391 -0.022 2.275 -1.258 3.125 -2.506 0.983 -1.435 1.391 -2.826 1.413 -2.903 -0.033 -0.011 -2.705 -1.038 -2.737 -4.128 -0.022 -2.584 2.108 -3.82 2.207 -3.875 -1.215 -1.776 -3.08 -1.975 -3.731 -2.02 -1.7 -0.133 -3.124 0.926 -3.919 0.926zM15.001 5.056c0.717 -0.86 1.19 -2.063 1.058 -3.256 -1.026 0.044 -2.263 0.684 -3.002 1.545 -0.663 0.762 -1.236 1.987 -1.082 3.157 1.137 0.088 2.308 -0.585 3.025 -1.446" />
        </svg>
      )
    case 'macos':
      return (
        <svg {...shared} fill="none">
          {/* Authentic two-tone macOS Finder face */}
          <path
            d="M4.2 3.5h8.2c-.9 2.9-1.3 5.7-1.4 8.7h2.1c-.1 3 .4 5.7 1.1 8.3H4.2A2.2 2.2 0 0 1 2 18.3V5.7A2.2 2.2 0 0 1 4.2 3.5Z"
            fill="#1D9BF0"
          />
          <path
            d="M12.4 3.5h7.4A2.2 2.2 0 0 1 22 5.7v12.6a2.2 2.2 0 0 1-2.2 2.2h-5.6c-.7-2.6-1.2-5.3-1.1-8.3H11c.1-3 .5-5.8 1.4-8.7Z"
            fill="#93D5FF"
          />
          <path
            d="M7.6 8.3v2.3M16.4 8.3v2.3"
            stroke="#0F172A"
            strokeWidth={1.85}
            strokeLinecap="round"
          />
          <path
            d="M6.8 15.1c1.4 1.6 3.2 2.4 5.2 2.4s3.8-.8 5.2-2.4"
            stroke="#0F172A"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'android':
      return (
        <svg
          {...shared}
          fill="currentColor"
          style={{ ...shared.style, color: 'light-dark(#1e8e3e, #3ddc84)' }}
        >
          <path
            fillRule="evenodd"
            d="M22.168 17.519q-0.01 -0.063 -0.02 -0.125a10.255 10.255 0 0 0 -1.023 -3.062 10.368 10.368 0 0 0 -0.747 -1.219 10.3 10.3 0 0 0 -1.128 -1.329 10.305 10.305 0 0 0 -1.816 -1.44q0.006 -0.01 0.012 -0.02 0.31 -0.535 0.62 -1.07l0.606 -1.045a534.787 534.787 0 0 0 0.435 -0.751q0.052 -0.089 0.082 -0.184a0.945 0.945 0 0 0 -0.088 -0.773 0.935 0.935 0 0 0 -0.326 -0.325 0.949 0.949 0 0 0 -0.4 -0.129 0.949 0.949 0 0 0 -0.322 0.028 0.939 0.939 0 0 0 -0.572 0.437q-0.218 0.375 -0.435 0.751l-0.606 1.045c-0.206 0.357 -0.413 0.713 -0.62 1.07q-0.034 0.058 -0.068 0.117c-0.031 -0.012 -0.062 -0.025 -0.094 -0.037 -1.138 -0.434 -2.373 -0.672 -3.664 -0.672q-0.053 0 -0.106 0.001A10.259 10.259 0 0 0 8.609 9.357q-0.178 0.062 -0.353 0.131 -0.032 -0.055 -0.063 -0.109 -0.31 -0.535 -0.62 -1.07l-0.606 -1.045a594.283 594.283 0 0 1 -0.435 -0.751A0.939 0.939 0 0 0 5.638 6.048a0.935 0.935 0 0 0 -0.4 0.129 0.938 0.938 0 0 0 -0.428 0.567 0.943 0.943 0 0 0 0.095 0.714l0.435 0.751 0.606 1.045c0.206 0.357 0.413 0.713 0.62 1.07 0.001 0.003 0.003 0.006 0.005 0.009a10.341 10.341 0 0 0 -1.833 1.452 10.368 10.368 0 0 0 -1.128 1.329 10.219 10.219 0 0 0 -0.747 1.219 10.259 10.259 0 0 0 -1.023 3.062 10.305 10.305 0 0 0 -0.079 0.576h20.464a10.436 10.436 0 0 0 -0.059 -0.451zM17.316 15.139c-0.409 0.273 -1.014 0.084 -1.35 -0.421 -0.336 -0.506 -0.277 -1.137 0.133 -1.409 0.409 -0.273 1.014 -0.084 1.35 0.421 0.336 0.506 0.277 1.137 -0.133 1.409zM8.037 14.719c-0.336 0.506 -0.94 0.694 -1.35 0.422 -0.409 -0.273 -0.469 -0.904 -0.133 -1.409 0.336 -0.506 0.94 -0.694 1.35 -0.422 0.409 0.273 0.469 0.904 0.133 1.409z"
          />
        </svg>
      )
    case 'testflight':
      return (
        <svg
          {...shared}
          fill="none"
          style={{ ...shared.style, color: 'light-dark(#007aff, #38bdf8)' }}
        >
          <circle
            cx={12}
            cy={12}
            r={9}
            stroke="currentColor"
            strokeWidth={1.6}
            strokeOpacity={0.35}
          />
          <path
            d="M12 12 12 4.5M12 12 18.5 15.8M12 12 5.5 15.8"
            stroke="currentColor"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <circle cx={12} cy={12} r={2.2} fill="currentColor" />
        </svg>
      )
    case 'google-play':
      return (
        <svg {...shared} fill="none">
          <path
            d="M4.5 3.5 14 12 4.5 20.5a1.5 1.5 0 0 1-.5-1.1V4.6c0-.4.2-.8.5-1.1Z"
            fill="#34A853"
          />
          <path d="M4.5 3.5 16.8 10.3 14 12 4.5 3.5Z" fill="#4285F4" />
          <path d="M4.5 20.5 14 12l2.8 1.7-12.3 6.8Z" fill="#EA4335" />
          <path d="m16.8 10.3 2.9 1.6c.4.2.4.8 0 1l-2.9 1.6L14 12l2.8-1.7Z" fill="#FBBC04" />
        </svg>
      )
    case 'windows':
      return (
        <svg
          {...shared}
          fill="currentColor"
          style={{ ...shared.style, color: 'light-dark(#0078d4, #4cc2ff)' }}
        >
          <path d="M3 3h8.35v8.35H3ZM12.65 3H21v8.35h-8.35ZM3 12.65h8.35V21H3Zm9.65 0H21V21h-8.35Z" />
        </svg>
      )
    case 'linux':
      return (
        <svg {...shared} fill="none">
          <path
            fill="currentColor"
            fillRule="evenodd"
            d="M12 2.4C9.55 2.4 8 4.2 8 6.8C8 8.05 8.35 9.05 7.5 10.2C6.2 11.95 4.35 14.2 4.85 15.85C5.2 16.95 6.45 16.85 7.45 15.9C7.85 17.95 9.15 19.35 12 19.35C14.85 19.35 16.15 17.95 16.55 15.9C17.55 16.85 18.8 16.95 19.15 15.85C19.65 14.2 17.8 11.95 16.5 10.2C15.65 9.05 16 8.05 16 6.8C16 4.2 14.45 2.4 12 2.4ZM12 9.4C13.85 9.4 15.3 11.45 15.3 14.15C15.3 16.65 13.85 18.15 12 18.15C10.15 18.15 8.7 16.65 8.7 14.15C8.7 11.45 10.15 9.4 12 9.4Z"
          />
        </svg>
      )
    case 'api':
      return <Glyph name="code" size={size} />
    case 'mcp':
      return (
        <svg {...shared} fill="currentColor">
          <path d="M13.572 1.8a3.536 3.536 0 0 0 -2.508 1.034L3.038 10.861a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l8.026 -8.026a2.117 2.117 0 0 1 3.01 0 2.117 2.117 0 0 1 0 3.01L9.101 12.825l-0.085 0.085a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l0.085 -0.083 5.976 -5.979a2.117 2.117 0 0 1 3.011 0l0.042 0.043a2.117 2.117 0 0 1 0 3.009l-7.259 7.259a1.666 1.666 0 0 0 0 2.342l1.49 1.49a0.71 0.71 0 0 0 1.003 0 0.71 0.71 0 0 0 0 -1.003l-1.49 -1.49a0.226 0.226 0 0 1 0 -0.335l7.259 -7.259a3.557 3.557 0 0 0 0 -5.015l-0.043 -0.043a3.536 3.536 0 0 0 -2.508 -1.035c-0.17 0 -0.341 0.017 -0.51 0.041a3.544 3.544 0 0 0 -0.994 -3.019A3.536 3.536 0 0 0 13.572 1.8m0 2.833a0.714 0.714 0 0 0 -0.501 0.208L7.134 10.776a3.558 3.558 0 0 0 0 5.017 3.558 3.558 0 0 0 5.017 0L18.086 9.858a0.71 0.71 0 0 0 0 -1.003 0.71 0.71 0 0 0 -1.003 0l-5.937 5.936a2.117 2.117 0 0 1 -3.009 0 2.117 2.117 0 0 1 0 -3.009l5.936 -5.937a0.71 0.71 0 0 0 0 -1.003 0.714 0.714 0 0 0 -0.501 -0.208" />
        </svg>
      )
    case 'cli':
      return <Glyph name="terminal" size={size} />
    case 'sdk':
      return <Glyph name="box" size={size} />
    case 'claude-plugin':
      return (
        <svg
          {...shared}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          style={{ ...shared.style, color: 'light-dark(#c05836, #ee8b68)' }}
        >
          <path d="M12 12L12 2.5M12 12L16.55 4.12M12 12L20.23 7.25M12 12L21.1 12M12 12L20.23 16.75M12 12L16.55 19.88M12 12L12 21.5M12 12L7.45 19.88M12 12L3.77 16.75M12 12L2.9 12M12 12L3.77 7.25M12 12L7.45 4.12" />
          <circle cx={12} cy={12} r={1.9} fill="currentColor" stroke="none" />
        </svg>
      )
    case 'codex-plugin':
      return (
        <svg {...shared} fill="currentColor">
          <path d="M19.721 9.92C20.132 8.379 19.734 6.667 18.525 5.458C17.316 4.25 15.604 3.851 14.063 4.262C12.934 3.135 11.252 2.625 9.6 3.067C7.949 3.51 6.747 4.793 6.333 6.333C4.793 6.747 3.509 7.949 3.067 9.6C2.625 11.252 3.135 12.934 4.262 14.063C3.851 15.604 4.25 17.316 5.458 18.525C6.667 19.734 8.379 20.133 9.921 19.721C11.049 20.848 12.732 21.359 14.383 20.916C16.034 20.474 17.236 19.19 17.65 17.65C19.19 17.236 20.474 16.034 20.916 14.383C21.359 12.732 20.848 11.05 19.721 9.921V9.92Z" />
        </svg>
      )
    case 'qr':
      return <Glyph name="qr" size={size} />
  }
}

/**
 * Bare native platform logo (NO rounded-square app-icon box!).
 * - When building/pending: crisp circular Disposabl-colored orbiting loader ring
 *   (coral #FF6B57 -> warm amber #FF9248 -> Disposabl emerald #34D399) wraps smoothly around the bare logo.
 * - When live/error: tiny crisp bottom-right status indicator badge with cutout halo.
 */
export function PlatformStatusGlyph({
  platform,
  status,
  type,
  size = 34,
}: {
  platform: PlatformKey
  status?: DeploymentStatus
  type?: DeploymentType
  size?: number
}) {
  const isNativeTarget = platform === 'ios' || platform === 'android' || platform === 'macos'
  const isBusy = status === 'building' || status === 'pending'
  const isOta = type === 'ota'
  const iconSize = Math.round(size * 0.62)

  let badgeBg: string | null = null
  let badgeKind: 'check' | 'bolt' | 'down' | 'error' | null = null

  if (status === 'error' || status === 'failed') {
    badgeBg = 'var(--ds-error)'
    badgeKind = 'error'
  } else if (status === 'success') {
    if (isNativeTarget && isOta) {
      badgeBg = 'var(--ds-ota)'
      badgeKind = 'bolt'
    } else if (isNativeTarget) {
      badgeBg = 'var(--ds-native)'
      badgeKind = 'down'
    } else {
      badgeBg = 'var(--ds-emerald)'
      badgeKind = 'check'
    }
  }

  const ringSize = size + 6

  return (
    <span
      className="ds-badge-host"
      style={{
        width: size,
        height: size,
        borderRadius: 999,
      }}
    >
      {isBusy ? (
        <svg
          width={ringSize}
          height={ringSize}
          viewBox="0 0 40 40"
          fill="none"
          className="ds-spin-linear"
          aria-hidden="true"
          style={{ position: 'absolute', inset: -3, pointerEvents: 'none' }}
        >
          <circle
            cx={20}
            cy={20}
            r={18}
            stroke="var(--ds-border-strong)"
            strokeOpacity={0.35}
            strokeWidth={2}
          />
          {/* Disposabl signature tri-tone orbiting arc */}
          <path
            d="M20 2 A18 18 0 0 1 35.6 11"
            stroke="#FF6B57"
            strokeWidth={2.4}
            strokeLinecap="round"
          />
          <path
            d="M35.6 11 A18 18 0 0 1 37.8 22.8"
            stroke="#FF9248"
            strokeWidth={2.2}
            strokeLinecap="round"
          />
          <path
            d="M37.8 22.8 A18 18 0 0 1 31 34.2"
            stroke="#34D399"
            strokeWidth={2}
            strokeLinecap="round"
            strokeOpacity={0.85}
          />
        </svg>
      ) : null}

      <span style={{ opacity: !status ? 0.42 : 1, display: 'inline-flex' }}>
        <PlatformIcon platform={platform} size={iconSize} />
      </span>

      {badgeBg && badgeKind ? (
        <span
          className="ds-sub-badge"
          style={{
            backgroundColor: badgeBg,
            color: '#ffffff',
            right: -1,
            bottom: -1,
          }}
          aria-hidden="true"
        >
          <svg width={8} height={8} viewBox="0 0 12 12" fill="none">
            {badgeKind === 'check' ? (
              <path
                d="M2.5 6.2 5 8.7 9.5 3.5"
                stroke="#ffffff"
                strokeWidth={2.1}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : badgeKind === 'bolt' ? (
              <path d="M6.8 1.5 3 6.6h3L5.2 10.5 9 5.4H6l.8-3.9Z" fill="#ffffff" />
            ) : badgeKind === 'down' ? (
              <path
                d="M6 2.5v6.5M3.5 6.5 6 9l2.5-2.5"
                stroke="#ffffff"
                strokeWidth={1.9}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : (
              <path d="M6 3v3.8M6 9h.01" stroke="#ffffff" strokeWidth={2.1} strokeLinecap="round" />
            )}
          </svg>
        </span>
      ) : null}
    </span>
  )
}

export function PreviewStatusIcon({
  status,
  size = 18,
}: {
  status: 'published' | 'pending' | 'archived' | 'error'
  size?: number
}) {
  if (status === 'published') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx={10} cy={10} r={8.5} fill="var(--ds-emerald)" />
        <path
          d="m6.3 10.2 2.4 2.4 5-5.2"
          stroke="#ffffff"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  if (status === 'error') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx={10} cy={10} r={8.5} fill="var(--ds-error)" />
        <path d="M10 6v4.8M10 14h.01" stroke="#ffffff" strokeWidth={2.1} strokeLinecap="round" />
      </svg>
    )
  }
  if (status === 'archived') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx={10} cy={10} r={8} stroke="var(--ds-neutral)" strokeWidth={1.7} />
        <path
          d="M8.3 7v6M11.7 7v6"
          stroke="var(--ds-neutral)"
          strokeWidth={1.7}
          strokeLinecap="round"
        />
      </svg>
    )
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      className="ds-spin-linear"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <circle cx={10} cy={10} r={8} stroke="rgba(217, 119, 6, 0.25)" strokeWidth={2} />
      <path
        d="M10 2 A8 8 0 0 1 18 10"
        stroke="var(--ds-amber)"
        strokeWidth={2.1}
        strokeLinecap="round"
      />
    </svg>
  )
}

export function DeviceKindIcon({
  kind,
  size = 18,
}: {
  kind: 'duo' | 'android' | 'ios'
  size?: number
}) {
  if (kind === 'android') return <PlatformIcon platform="android" size={size} />
  if (kind === 'duo') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x={1.5} y={3} width={17} height={14} rx={2.6} />
        <path d="M10 3v14" strokeDasharray="2 1.6" />
        <rect x={4.2} y={5.3} width={3.1} height={1.1} rx={0.5} fill="currentColor" stroke="none" />
      </svg>
    )
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect x={5} y={1.8} width={10} height={16.4} rx={2.4} />
      <rect x={8.2} y={3.7} width={3.6} height={1.1} rx={0.5} fill="currentColor" stroke="none" />
      <path d="M8.5 16h3" strokeLinecap="round" />
    </svg>
  )
}

const TILE_PALETTE = [
  { bg: 'light-dark(#dce7d8, #304037)', fg: 'light-dark(#1b2724, #e5eee7)' },
  { bg: 'light-dark(#dfe4f6, #343b59)', fg: 'light-dark(#1b2724, #e8ecff)' },
  { bg: 'light-dark(#f3e4eb, #4b3441)', fg: 'light-dark(#2a1820, #fcebf3)' },
  { bg: 'light-dark(#f1e5d1, #493d31)', fg: 'light-dark(#2c2014, #f8efe0)' },
  { bg: 'light-dark(#d9e9e7, #2b4542)', fg: 'light-dark(#142826, #e2f5f3)' },
] as const

export function appTileColors(slug: string) {
  let sum = 0
  for (let i = 0; i < slug.length; i++) sum += slug.charCodeAt(i)
  return TILE_PALETTE[sum % TILE_PALETTE.length]!
}

export function AppTile({
  name,
  slug,
  size = 40,
  health,
}: {
  name: string
  slug: string
  size?: number
  health?: 'live' | 'building' | 'error' | 'pending'
}) {
  const palette = appTileColors(slug)
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? 'D'
  const healthBg =
    health === 'live'
      ? 'var(--ds-emerald)'
      : health === 'building'
        ? 'var(--ds-amber)'
        : health === 'error'
          ? 'var(--ds-error)'
          : null

  return (
    <span
      className="ds-badge-host"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.27),
        backgroundColor: palette.bg,
        color: palette.fg,
        fontSize: Math.round(size * 0.42),
        fontWeight: 700,
        letterSpacing: '-0.02em',
      }}
      aria-hidden="true"
    >
      {initial}
      {healthBg ? (
        <span
          className={health === 'building' ? 'ds-sub-badge ds-pulse' : 'ds-sub-badge'}
          style={{
            width: 11,
            height: 11,
            backgroundColor: healthBg,
            right: -2,
            bottom: -2,
          }}
        />
      ) : null}
    </span>
  )
}
