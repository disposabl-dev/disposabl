// Disposabl brand mark, inlined from Exact assets
// (apps/apps/assets/disposabl-light.svg / disposabl-dark.svg).
// The artwork is multicolor (ink/paper + coral play triangle), so the
// original fills are preserved; `dark` selects the dark-scheme variant.

export function DisposablMark({ dark = false, size = 26 }: { dark?: boolean; size?: number }) {
  const ink = dark ? '#F8F5EF' : '#101A32'
  const paper = dark ? '#101A32' : '#F8F5EF'
  return (
    <svg
      width={size}
      height={size}
      viewBox="65 115 800 800"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' } satisfies One.CSSProperties}
    >
      <path
        fill={ink}
        d="M616 142h166v740H616v-76c-52 53-119 80-201 80-151 0-274-123-274-274s123-274 274-274c74 0 141 28 201 80V142Zm-183 362c-61 0-110 49-110 109s49 109 110 109 110-49 110-109-49-109-110-109Z"
      />
      <rect x="285" y="413" width="331" height="315" rx="36" fill={paper} />
      <path d="M285 489h331" stroke={ink} strokeWidth="24" />
      <circle cx="336" cy="451" r="12" fill={ink} />
      <circle cx="375" cy="451" r="12" fill={ink} opacity=".42" />
      <path d="m378 574 154-64v205l-154-75V574Z" fill="#FF6B57" />
    </svg>
  )
}
