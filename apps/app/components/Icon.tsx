const paths = {
  pause: 'M9 5v14M15 5v14',
  play: 'M7 4v16l12-8Z',
  left: 'm15 6-6 6 6 6',
  plus: 'M12 5v14M5 12h14',
  apps: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  chat: 'M7 20l-4 1 1-5a9 9 0 1 1 3 4ZM8 10h8M8 14h5',
  new: 'M13 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-7M10 14l1-4 7-7a2.1 2.1 0 0 1 3 3l-7 7z',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
  ios: 'M8 2.5h8a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM11 5h2M11 19h2',
  macos: 'M5 4.5h14a1 1 0 0 1 1 1V16H4V5.5a1 1 0 0 1 1-1ZM2 18.5h20',
  android: 'M3 17a9 9 0 0 1 18 0ZM6 5l2.5 4m9.5-4-2.5 4M8 13h.3m7.4 0h.3',
  devices: 'M13 16H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v2M8 19h4m-2-3v3m5-8h6v10h-6z',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  right: 'm9 6 6 6-6 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  down: 'm6 9 6 6 6-6',
  open: 'M6 18 18 6M7 6h11v11',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  check: 'm5 12 5 5L20 7',
  refresh: 'M20 6v5h-5M4 18v-5h5M20 11a8 8 0 0 0-15-3m-1 5a8 8 0 0 0 15 3',
  layers: 'm3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5',
  close: 'm6 6 12 12M6 18 18 6',
  logout: 'M10 4H4v16h6M9 12h12m-5-5 5 5-5 5',
  attach:
    'm20 11-8.5 8.5a5.7 5.7 0 0 1-8-8L12 3a4 4 0 0 1 5.7 5.7L9.2 17.2a2.2 2.2 0 0 1-3.1-3.1l8-8',
  mic: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0zM5 10v2a7 7 0 1 0 14 0v-2M12 19v3',
  stop: 'M6 6h12v12H6z',
  account:
    'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM6 18a7 7 0 0 1 12 0',
}
export type IconName = keyof typeof paths

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  )
}

// The mark in assets/logo-light.svg, with its ink inherited from the theme.
export function Mark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="65 115 800 800" fill="none" aria-hidden="true">
      <path
        fill="currentColor"
        d="M616 142h166v740H616v-76c-52 53-119 80-201 80-151 0-274-123-274-274s123-274 274-274c74 0 141 28 201 80V142Z"
      />
      <rect x="285" y="413" width="331" height="315" rx="36" fill="#f8f5ef" />
      <path d="M285 489h331" stroke="#101a32" strokeWidth="24" />
      <circle cx="336" cy="451" r="12" fill="#101a32" />
      <circle cx="375" cy="451" r="12" fill="#101a32" opacity=".42" />
      <path d="m378 574 154-64v205l-154-75V574Z" fill="#ff6b57" />
    </svg>
  )
}
