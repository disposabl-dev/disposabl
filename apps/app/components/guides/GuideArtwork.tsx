import type { GuideArtKind } from './catalog'

/**
 * Dual-polarity architectural SVG illustrations for Guides and StoryPlayer.
 * Uses only canonical Disposabl surface, hairline, ink, and Coral accent tokens
 * so every guide looks editorial and razor-sharp in both warm alabaster light and OLED dark.
 */
export function GuideArtwork({
  kind,
  size = 'card',
}: {
  kind: GuideArtKind
  size?: 'card' | 'hero'
}) {
  const height = size === 'hero' ? 168 : 112
  return (
    <div
      aria-hidden="true"
      style={{
        width: '100%',
        height,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <svg
        width={size === 'hero' ? 280 : 220}
        height={height}
        viewBox="0 0 220 112"
        fill="none"
        style={{ display: 'block', maxWidth: '100%' }}
      >
        {kind === 'build' ? (
          <>
            <rect
              x="22"
              y="18"
              width="126"
              height="78"
              rx="12"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.2"
            />
            <circle cx="34" cy="29" r="2.5" fill="var(--ds-border-strong)" />
            <circle cx="43" cy="29" r="2.5" fill="var(--ds-border-strong)" />
            <rect
              x="34"
              y="42"
              width="58"
              height="7"
              rx="3.5"
              fill="var(--ds-ink)"
              opacity="0.85"
            />
            <rect
              x="34"
              y="55"
              width="84"
              height="5"
              rx="2.5"
              fill="var(--ds-ink-muted)"
              opacity="0.38"
            />
            <rect x="34" y="68" width="44" height="16" rx="8" fill="var(--ds-coral)" />
            <rect
              x="132"
              y="14"
              width="58"
              height="86"
              rx="14"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.3"
            />
            <rect x="151" y="21" width="20" height="3" rx="1.5" fill="var(--ds-border-strong)" />
            <rect x="142" y="34" width="38" height="22" rx="7" fill="var(--ds-surface-2)" />
            <circle cx="152" cy="45" r="4.5" fill="var(--ds-coral)" />
            <rect
              x="142"
              y="63"
              width="38"
              height="5"
              rx="2.5"
              fill="var(--ds-ink)"
              opacity="0.6"
            />
            <rect
              x="142"
              y="73"
              width="26"
              height="5"
              rx="2.5"
              fill="var(--ds-ink-muted)"
              opacity="0.35"
            />
          </>
        ) : null}

        {kind === 'split' ? (
          <>
            <rect
              x="24"
              y="16"
              width="172"
              height="80"
              rx="14"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.3"
            />
            <line
              x1="110"
              y1="16"
              x2="110"
              y2="96"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.2"
            />
            <rect x="36" y="30" width="52" height="14" rx="7" fill="var(--ds-surface-2)" />
            <rect x="48" y="51" width="48" height="14" rx="7" fill="var(--ds-coral-soft)" />
            <rect x="36" y="73" width="60" height="11" rx="5.5" fill="var(--ds-surface-2)" />
            <rect x="122" y="28" width="62" height="36" rx="9" fill="var(--ds-surface-2)" />
            <circle cx="136" cy="46" r="6" fill="var(--ds-coral)" />
            <rect
              x="148"
              y="40"
              width="26"
              height="4.5"
              rx="2.2"
              fill="var(--ds-ink)"
              opacity="0.7"
            />
            <rect
              x="148"
              y="48"
              width="18"
              height="4"
              rx="2"
              fill="var(--ds-ink-muted)"
              opacity="0.4"
            />
            <rect x="122" y="72" width="36" height="10" rx="5" fill="var(--ds-ink)" opacity="0.8" />
          </>
        ) : null}

        {kind === 'voice' ? (
          <>
            <rect
              x="34"
              y="30"
              width="152"
              height="52"
              rx="26"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.3"
            />
            <rect
              x="64"
              y="50"
              width="4.5"
              height="12"
              rx="2.25"
              fill="var(--ds-ink-muted)"
              opacity="0.5"
            />
            <rect
              x="76"
              y="42"
              width="4.5"
              height="28"
              rx="2.25"
              fill="var(--ds-ink)"
              opacity="0.75"
            />
            <rect x="88" y="37" width="4.5" height="38" rx="2.25" fill="var(--ds-coral)" />
            <rect
              x="100"
              y="45"
              width="4.5"
              height="22"
              rx="2.25"
              fill="var(--ds-coral)"
              opacity="0.85"
            />
            <rect x="112" y="39" width="4.5" height="34" rx="2.25" fill="var(--ds-coral)" />
            <rect
              x="124"
              y="46"
              width="4.5"
              height="20"
              rx="2.25"
              fill="var(--ds-ink)"
              opacity="0.75"
            />
            <rect
              x="136"
              y="42"
              width="4.5"
              height="28"
              rx="2.25"
              fill="var(--ds-ink)"
              opacity="0.6"
            />
            <rect
              x="148"
              y="50"
              width="4.5"
              height="12"
              rx="2.25"
              fill="var(--ds-ink-muted)"
              opacity="0.5"
            />
          </>
        ) : null}

        {kind === 'code' ? (
          <>
            <path
              d="M46 78 C72 78, 74 36, 110 36 L172 36"
              stroke="var(--ds-coral)"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <line
              x1="46"
              y1="78"
              x2="172"
              y2="78"
              stroke="var(--ds-border-strong)"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle
              cx="46"
              cy="78"
              r="7"
              fill="var(--ds-surface)"
              stroke="var(--ds-ink)"
              strokeWidth="2"
            />
            <circle
              cx="110"
              cy="36"
              r="7"
              fill="var(--ds-surface)"
              stroke="var(--ds-coral)"
              strokeWidth="2.2"
            />
            <circle
              cx="110"
              cy="78"
              r="6"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="2"
            />
            <circle cx="172" cy="36" r="7" fill="var(--ds-coral)" />
            <circle
              cx="172"
              cy="78"
              r="6"
              fill="var(--ds-surface)"
              stroke="var(--ds-ink)"
              strokeWidth="2"
            />
          </>
        ) : null}

        {kind === 'stores' ? (
          <>
            <rect
              x="44"
              y="18"
              width="60"
              height="76"
              rx="15"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.3"
            />
            <rect
              x="116"
              y="18"
              width="60"
              height="76"
              rx="15"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.3"
            />
            <circle cx="74" cy="48" r="14" fill="var(--ds-coral-soft)" />
            <path
              d="M68 48 L72.5 52.5 L80.5 43.5"
              stroke="var(--ds-coral)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect
              x="57"
              y="72"
              width="34"
              height="5"
              rx="2.5"
              fill="var(--ds-ink)"
              opacity="0.65"
            />
            <circle cx="146" cy="48" r="14" fill="var(--ds-emerald-soft)" />
            <path
              d="M140 48 L144.5 52.5 L152.5 43.5"
              stroke="var(--ds-emerald)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect
              x="129"
              y="72"
              width="34"
              height="5"
              rx="2.5"
              fill="var(--ds-ink)"
              opacity="0.65"
            />
          </>
        ) : null}

        {kind === 'credits' ? (
          <>
            <rect
              x="30"
              y="22"
              width="74"
              height="68"
              rx="14"
              fill="var(--ds-surface)"
              stroke="var(--ds-border-strong)"
              strokeWidth="1.2"
            />
            <rect
              x="42"
              y="35"
              width="26"
              height="5"
              rx="2.5"
              fill="var(--ds-ink-muted)"
              opacity="0.45"
            />
            <rect x="42" y="48" width="34" height="10" rx="5" fill="var(--ds-ink)" opacity="0.85" />
            <rect
              x="42"
              y="67"
              width="44"
              height="5"
              rx="2.5"
              fill="var(--ds-ink-muted)"
              opacity="0.35"
            />
            <rect
              x="114"
              y="18"
              width="76"
              height="76"
              rx="14"
              fill="var(--ds-surface)"
              stroke="var(--ds-coral)"
              strokeWidth="1.6"
            />
            <rect x="126" y="31" width="26" height="5" rx="2.5" fill="var(--ds-coral)" />
            <rect
              x="126"
              y="45"
              width="42"
              height="11"
              rx="5.5"
              fill="var(--ds-ink)"
              opacity="0.9"
            />
            <rect x="126" y="66" width="52" height="12" rx="6" fill="var(--ds-coral)" />
          </>
        ) : null}
      </svg>
    </div>
  )
}
