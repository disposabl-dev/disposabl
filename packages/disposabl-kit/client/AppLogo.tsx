import { useUserScheme } from 'one'

/**
 * Dual-polarity, background-less Disposabl vector mark.
 * Uses an even-odd rounded-window cutout so the underlying light/dark OLED surface
 * shows cleanly through with zero solid background box.
 */
export function AppLogo({ size = 34, dark }: { size?: number; dark?: boolean }) {
  const { value: scheme } = useUserScheme()
  const isDark = dark ?? scheme === 'dark'
  const ink = isDark ? '#F8F5EF' : '#101A32'

  return (
    <svg
      className="app-logo"
      width={size}
      height={size}
      viewBox="65 115 800 800"
      fill="none"
      aria-hidden="true"
      style={{ width: size, height: size, flexShrink: 0, display: 'block' }}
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
