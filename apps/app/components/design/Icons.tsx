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
  | 'user'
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
  | 'flag'
  | 'gift'
  | 'shield'
  | 'credit'
  | 'wifi'
  | 'usb'
  | 'device-install'
  | 'eye'
  | 'globe'
  | 'crosshair'
  | 'tablet'
  | 'image'

type Shape =
  | { t: 'p'; d: string; f?: 'tint' | 'solid' | 'op'; op?: number; sw?: number; s?: 'none' }
  | {
      t: 'r'
      x: number
      y: number
      w: number
      h: number
      rx?: number
      f?: 'tint' | 'solid' | 'filled'
      s?: 'none'
    }
  | { t: 'c'; cx: number; cy: number; r: number; f?: 'tint' | 'solid'; s?: 'none' }

const GLYPHS: Record<GlyphName, readonly Shape[]> = {
  home: [
    {
      t: 'p',
      d: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1v-9.5Z',
      f: 'tint',
    },
  ],
  chat: [
    {
      t: 'p',
      d: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.3A8.5 8.5 0 1 1 21 11.5Z',
      f: 'tint',
    },
    { t: 'p', d: 'M8.5 10.25h7M8.5 13.75h4.5' },
  ],
  apps: [
    { t: 'r', x: 3.5, y: 3.5, w: 7, h: 7, rx: 2, f: 'tint' },
    { t: 'r', x: 13.5, y: 3.5, w: 7, h: 7, rx: 2, f: 'tint' },
    { t: 'r', x: 3.5, y: 13.5, w: 7, h: 7, rx: 2, f: 'tint' },
    { t: 'r', x: 13.5, y: 13.5, w: 7, h: 7, rx: 2, f: 'tint' },
  ],
  guides: [
    { t: 'c', cx: 12, cy: 12, r: 9, f: 'tint' },
    { t: 'p', d: 'M10 8.5 16 12l-6 3.5V8.5Z', f: 'solid', s: 'none' },
  ],
  sparkle: [
    {
      t: 'p',
      d: 'M12 2.5 14.4 9.6 21.5 12 14.4 14.4 12 21.5 9.6 14.4 2.5 12 9.6 9.6Z',
      f: 'op',
      op: 0.18,
    },
  ],
  plus: [{ t: 'p', d: 'M12 5v14M5 12h14' }],
  send: [{ t: 'p', d: 'M12 19V5M6 11l6-6 6 6', sw: 2.1 }],
  mic: [
    { t: 'r', x: 9, y: 3, w: 6, h: 11, rx: 3, f: 'tint' },
    { t: 'p', d: 'M5.5 10.5a6.5 6.5 0 0 0 13 0' },
    { t: 'p', d: 'M12 17v4M8.5 21h7' },
  ],
  stop: [{ t: 'r', x: 6.5, y: 6.5, w: 11, h: 11, rx: 2.5, f: 'solid', s: 'none' }],
  steer: [{ t: 'p', d: 'M7 18V9a4 4 0 0 1 4-4h7M14 2l4 3-4 3' }],
  history: [
    { t: 'p', d: 'M3 12a9 9 0 1 0 3-6.7L3 8' },
    { t: 'p', d: 'M3 3v5h5M12 7v5l3 2' },
  ],
  attach: [
    {
      t: 'p',
      d: 'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 1 1 5.7 5.7l-9.2 9.2a2 2 0 1 1-2.8-2.8l8.5-8.5',
    },
  ],
  copy: [
    { t: 'r', x: 9, y: 9, w: 11, h: 11, rx: 2.5 },
    { t: 'p', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' },
  ],
  check: [{ t: 'p', d: 'm5 12.5 4.5 4.5L19 7.5', sw: 2.2 }],
  close: [{ t: 'p', d: 'M6 6l12 12M18 6 6 18' }],
  search: [
    { t: 'c', cx: 11, cy: 11, r: 7 },
    { t: 'p', d: 'm20 20-3.8-3.8' },
  ],
  settings: [
    { t: 'p', d: 'M4 7h10M18 7h2M4 17h4M12 17h8' },
    { t: 'c', cx: 16, cy: 7, r: 2.2 },
    { t: 'c', cx: 10, cy: 17, r: 2.2 },
  ],
  user: [
    { t: 'c', cx: 12, cy: 8, r: 4 },
    { t: 'p', d: 'M4 20a8 6.5 0 0 1 16 0' },
  ],
  share: [
    { t: 'p', d: 'M12 3v12M7.5 7.5 12 3l4.5 4.5' },
    { t: 'p', d: 'M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6' },
  ],
  external: [{ t: 'p', d: 'M7 17 17 7M9 7h8v8' }],
  split: [
    { t: 'r', x: 3, y: 4, w: 18, h: 16, rx: 3 },
    { t: 'p', d: 'M12 4v16' },
    { t: 'r', x: 12, y: 4, w: 9, h: 16, rx: 2, f: 'filled', s: 'none' },
  ],
  'split-v': [
    { t: 'r', x: 3, y: 4, w: 18, h: 16, rx: 3 },
    { t: 'p', d: 'M3 12h18' },
  ],
  expand: [{ t: 'p', d: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' }],
  back: [{ t: 'p', d: 'm15 18-6-6 6-6' }],
  'chevron-right': [{ t: 'p', d: 'm9 6 6 6-6 6' }],
  'chevron-down': [{ t: 'p', d: 'm6 9 6 6 6-6' }],
  more: [
    { t: 'c', cx: 6, cy: 12, r: 1.6, f: 'solid', s: 'none' },
    { t: 'c', cx: 12, cy: 12, r: 1.6, f: 'solid', s: 'none' },
    { t: 'c', cx: 18, cy: 12, r: 1.6, f: 'solid', s: 'none' },
  ],
  trash: [
    { t: 'p', d: 'M3 6h18M8 6V4h8v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6' },
  ],
  lock: [
    { t: 'r', x: 5, y: 11, w: 14, h: 10, rx: 2.5 },
    { t: 'p', d: 'M8 11V7a4 4 0 0 1 8 0v4' },
  ],
  plug: [{ t: 'p', d: 'M12 22v-5M9 8V2M15 8V2M7 8h10v3a5 5 0 0 1-10 0V8Z' }],
  github: [
    {
      t: 'p',
      d: 'M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.35 9.35 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z',
      f: 'solid',
      s: 'none',
    },
  ],
  convex: [
    {
      t: 'p',
      d: 'M12 3a9 9 0 0 1 8 4.8l-3.6 2.1A5 5 0 0 0 12 7a5 5 0 0 0-4.9 4.1L3.1 10A9 9 0 0 1 12 3Z',
      f: 'solid',
      s: 'none',
    },
    {
      t: 'p',
      d: 'M20.9 14A9 9 0 0 1 12 21a9 9 0 0 1-8-4.8l3.6-2.1A5 5 0 0 0 12 17a5 5 0 0 0 4.9-4.1l4 1.1Z',
      f: 'op',
      op: 0.7,
      s: 'none',
    },
  ],
  qr: [
    { t: 'r', x: 3, y: 3, w: 7, h: 7, rx: 1.5 },
    { t: 'r', x: 14, y: 3, w: 7, h: 7, rx: 1.5 },
    { t: 'r', x: 3, y: 14, w: 7, h: 7, rx: 1.5 },
    { t: 'p', d: 'M14 14h3v3h-3zM19 14h2v2M14 19h2v2M19 19h2v2' },
  ],
  sun: [
    { t: 'c', cx: 12, cy: 12, r: 4 },
    {
      t: 'p',
      d: 'M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41',
    },
  ],
  moon: [{ t: 'p', d: 'M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z' }],
  refresh: [
    { t: 'p', d: 'M21 12a9 9 0 1 1-2.64-6.36L21 8' },
    { t: 'p', d: 'M21 3v5h-5' },
  ],
  play: [{ t: 'p', d: 'M7 5.5 19 12 7 18.5V5.5Z', f: 'solid', s: 'none' }],
  pause: [
    { t: 'r', x: 6, y: 5, w: 4, h: 14, rx: 1.5, f: 'solid', s: 'none' },
    { t: 'r', x: 14, y: 5, w: 4, h: 14, rx: 1.5, f: 'solid', s: 'none' },
  ],
  branch: [
    { t: 'c', cx: 6, cy: 6, r: 2.5 },
    { t: 'c', cx: 18, cy: 6, r: 2.5 },
    { t: 'c', cx: 6, cy: 18, r: 2.5 },
    { t: 'p', d: 'M6 8.5v7M18 8.5c0 4-3 5.5-12 5.5' },
  ],
  bolt: [{ t: 'p', d: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z', f: 'op', op: 0.22 }],
  box: [
    { t: 'p', d: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z' },
    { t: 'p', d: 'm4 7.5 8 4.5 8-4.5M12 12v9' },
  ],
  download: [{ t: 'p', d: 'M12 3v12M7.5 10.5 12 15l4.5-4.5M5 20h14' }],
  laptop: [
    { t: 'r', x: 4, y: 5, w: 16, h: 11, rx: 2 },
    { t: 'p', d: 'M2 19h20' },
  ],
  phone: [
    { t: 'r', x: 6, y: 2.5, w: 12, h: 19, rx: 3 },
    { t: 'p', d: 'M10 18h4' },
  ],
  code: [{ t: 'p', d: 'm8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16' }],
  terminal: [
    { t: 'r', x: 3, y: 5, w: 18, h: 14, rx: 2.5 },
    { t: 'p', d: 'm7 9 3 3-3 3M13 15h4' },
  ],
  meal: [{ t: 'p', d: 'M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3v18M17 3c2.5 1.5 3.5 4.5 3.5 7H17' }],
  flame: [
    {
      t: 'p',
      d: 'M12 3c2.5 3 6 5.8 6 10a6 6 0 1 1-12 0c0-2.1.9-4 2.2-5.4.2 1.7 1.3 2.6 2.3 2.9-.5-2.6.2-5.2 1.5-7.5Z',
      f: 'op',
      op: 0.16,
    },
  ],
  receipt: [
    { t: 'p', d: 'M5 3h14v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21V3Z' },
    { t: 'p', d: 'M8.5 8.5h7M8.5 12.5h5' },
  ],
  palette: [
    {
      t: 'p',
      d: 'M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4.5A4.5 4.5 0 0 0 21 7.5 4.5 4.5 0 0 0 16.5 3H12Z',
    },
    { t: 'c', cx: 7.5, cy: 10.5, r: 1, f: 'solid' },
    { t: 'c', cx: 10.5, cy: 7, r: 1, f: 'solid' },
  ],
  sidebar: [
    { t: 'r', x: 3, y: 4, w: 18, h: 16, rx: 3 },
    { t: 'p', d: 'M9 4v16' },
  ],
  'arrow-down': [{ t: 'p', d: 'M12 5v14M6 13l6 6 6-6' }],
  info: [
    { t: 'c', cx: 12, cy: 12, r: 9 },
    { t: 'p', d: 'M12 11v5M12 8h.01' },
  ],
  alert: [
    { t: 'c', cx: 12, cy: 12, r: 9 },
    { t: 'p', d: 'M12 8v4.5M12 16h.01' },
  ],
  clock: [
    { t: 'c', cx: 12, cy: 12, r: 9 },
    { t: 'p', d: 'M12 7v5l3.5 2' },
  ],
  flag: [{ t: 'p', d: 'M5 21V4m0 0h11l-1.5 4.5L16 13H5' }],
  gift: [
    { t: 'r', x: 3.5, y: 8.5, w: 17, h: 4, rx: 1, f: 'tint' },
    { t: 'p', d: 'M5.5 12.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-7.5M12 8.5V21' },
    {
      t: 'p',
      d: 'M12 8.5H8.5a2 2 0 1 1 0-4c2.2 0 3.5 4 3.5 4Zm0 0h3.5a2 2 0 1 0 0-4c-2.2 0-3.5 4-3.5 4Z',
    },
  ],
  shield: [
    { t: 'p', d: 'M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z', f: 'tint' },
    { t: 'p', d: 'm9.2 12.2 2 2 3.8-4' },
  ],
  credit: [
    { t: 'c', cx: 12, cy: 12, r: 8.5, f: 'tint' },
    {
      t: 'p',
      d: 'M12 7.5v9m2.6-6.8c0-1-1.1-1.7-2.6-1.7s-2.6.7-2.6 1.7c0 2.2 5.2 1.1 5.2 3.4 0 1-1.1 1.8-2.6 1.8s-2.6-.7-2.6-1.8',
    },
  ],
  wifi: [
    { t: 'p', d: 'M5 12.6a10 10 0 0 1 14 0' },
    { t: 'p', d: 'M8.5 16.1a5 5 0 0 1 7 0' },
    { t: 'c', cx: 12, cy: 19.5, r: 1, f: 'solid', s: 'none' },
  ],
  usb: [
    { t: 'p', d: 'M12 21V5m0 0-3 3m3-3 3 3' },
    { t: 'c', cx: 12, cy: 19.5, r: 1.5, f: 'solid', s: 'none' },
    { t: 'p', d: 'M12 14l-4.5-2.5V9.5' },
    { t: 'c', cx: 7.5, cy: 8.5, r: 1.2, f: 'solid', s: 'none' },
    { t: 'p', d: 'M12 12.5l4.5-2V8.5' },
    { t: 'r', x: 15.4, y: 6.8, w: 2.2, h: 2.2, rx: 0.4, f: 'solid', s: 'none' },
  ],
  'device-install': [
    { t: 'r', x: 5.5, y: 2.5, w: 13, h: 19, rx: 3, f: 'tint' },
    { t: 'p', d: 'M12 8v6.5m-2.8-2.6L12 14.7l2.8-2.8' },
  ],
  eye: [
    { t: 'p', d: 'M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z' },
    { t: 'c', cx: 12, cy: 12, r: 2.7 },
  ],
  globe: [
    { t: 'c', cx: 12, cy: 12, r: 9 },
    { t: 'p', d: 'M3.5 9h17M3.5 15h17' },
    { t: 'p', d: 'M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18' },
  ],
  crosshair: [
    { t: 'c', cx: 12, cy: 12, r: 7.5 },
    { t: 'p', d: 'M12 2.5v3.2M12 18.3v3.2M2.5 12h3.2M18.3 12h3.2' },
    { t: 'c', cx: 12, cy: 12, r: 1.4, f: 'solid', s: 'none' },
  ],
  tablet: [
    { t: 'r', x: 4.5, y: 2.5, w: 15, h: 19, rx: 2.5, f: 'tint' },
    { t: 'c', cx: 12, cy: 18.2, r: 0.9, f: 'solid', s: 'none' },
  ],
  image: [
    { t: 'r', x: 3.5, y: 4.5, w: 17, h: 15, rx: 2.5, f: 'tint' },
    { t: 'c', cx: 8.75, cy: 9.25, r: 1.4, f: 'solid', s: 'none' },
    { t: 'p', d: 'M4.5 16.5 9.5 12l3.5 3.2 2.5-2.2 4 3.5' },
  ],
}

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
  const fillTint = filled ? stroke : 'none'
  const fillOp = filled ? 0.16 : 0
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'block' }}
    >
      {GLYPHS[name].map((s, i) => {
        if (s.t === 'r' && s.f === 'filled' && !filled) return null
        const fill =
          s.f === 'solid' || s.f === 'op' || s.f === 'filled'
            ? stroke
            : s.f === 'tint'
              ? fillTint
              : undefined
        const fillOpacity =
          s.f === 'filled'
            ? 0.22
            : s.f === 'op'
              ? name === 'sparkle' && filled
                ? 1
                : s.op
              : s.f === 'tint'
                ? fillOp
                : undefined
        const strokeProp = s.s === 'none' ? 'none' : undefined
        if (s.t === 'c') {
          return (
            <circle
              key={i}
              cx={s.cx}
              cy={s.cy}
              r={s.r}
              fill={fill}
              fillOpacity={fillOpacity}
              stroke={strokeProp}
            />
          )
        }
        if (s.t === 'r') {
          return (
            <rect
              key={i}
              x={s.x}
              y={s.y}
              width={s.w}
              height={s.h}
              rx={s.rx}
              fill={fill}
              fillOpacity={fillOpacity}
              stroke={strokeProp}
            />
          )
        }
        return (
          <path
            key={i}
            d={s.d}
            fill={fill}
            fillOpacity={fillOpacity}
            stroke={strokeProp}
            strokeWidth={s.sw}
          />
        )
      })}
    </svg>
  )
}

const SOLID_PLATFORMS: Record<string, { d: string; color?: string; evenOdd?: boolean }> = {
  ios: {
    d: 'M12.129 7.662c-0.806 0 -2.053 -0.916 -3.366 -0.884 -1.734 0.023 -3.324 1.006 -4.217 2.562 -1.799 3.124 -0.464 7.738 1.291 10.277 0.861 1.236 1.877 2.626 3.223 2.583 1.292 -0.055 1.776 -0.839 3.345 -0.839 1.556 0 1.998 0.839 3.366 0.806 1.391 -0.022 2.275 -1.258 3.125 -2.506 0.983 -1.435 1.391 -2.826 1.413 -2.903 -0.033 -0.011 -2.705 -1.038 -2.737 -4.128 -0.022 -2.584 2.108 -3.82 2.207 -3.875 -1.215 -1.776 -3.08 -1.975 -3.731 -2.02 -1.7 -0.133 -3.124 0.926 -3.919 0.926zM15.001 5.056c0.717 -0.86 1.19 -2.063 1.058 -3.256 -1.026 0.044 -2.263 0.684 -3.002 1.545 -0.663 0.762 -1.236 1.987 -1.082 3.157 1.137 0.088 2.308 -0.585 3.025 -1.446',
  },
  android: {
    color: 'light-dark(#1e8e3e, #3ddc84)',
    evenOdd: true,
    d: 'M22.168 17.519q-0.01 -0.063 -0.02 -0.125a10.255 10.255 0 0 0 -1.023 -3.062 10.368 10.368 0 0 0 -0.747 -1.219 10.3 10.3 0 0 0 -1.128 -1.329 10.305 10.305 0 0 0 -1.816 -1.44q0.006 -0.01 0.012 -0.02 0.31 -0.535 0.62 -1.07l0.606 -1.045a534.787 534.787 0 0 0 0.435 -0.751q0.052 -0.089 0.082 -0.184a0.945 0.945 0 0 0 -0.088 -0.773 0.935 0.935 0 0 0 -0.326 -0.325 0.949 0.949 0 0 0 -0.4 -0.129 0.949 0.949 0 0 0 -0.322 0.028 0.939 0.939 0 0 0 -0.572 0.437q-0.218 0.375 -0.435 0.751l-0.606 1.045c-0.206 0.357 -0.413 0.713 -0.62 1.07q-0.034 0.058 -0.068 0.117c-0.031 -0.012 -0.062 -0.025 -0.094 -0.037 -1.138 -0.434 -2.373 -0.672 -3.664 -0.672q-0.053 0 -0.106 0.001A10.259 10.259 0 0 0 8.609 9.357q-0.178 0.062 -0.353 0.131 -0.032 -0.055 -0.063 -0.109 -0.31 -0.535 -0.62 -1.07l-0.606 -1.045a594.283 594.283 0 0 1 -0.435 -0.751A0.939 0.939 0 0 0 5.638 6.048a0.935 0.935 0 0 0 -0.4 0.129 0.938 0.938 0 0 0 -0.428 0.567 0.943 0.943 0 0 0 0.095 0.714l0.435 0.751 0.606 1.045c0.206 0.357 0.413 0.713 0.62 1.07 0.001 0.003 0.003 0.006 0.005 0.009a10.341 10.341 0 0 0 -1.833 1.452 10.368 10.368 0 0 0 -1.128 1.329 10.219 10.219 0 0 0 -0.747 1.219 10.259 10.259 0 0 0 -1.023 3.062 10.305 10.305 0 0 0 -0.079 0.576h20.464a10.436 10.436 0 0 0 -0.059 -0.451zM17.316 15.139c-0.409 0.273 -1.014 0.084 -1.35 -0.421 -0.336 -0.506 -0.277 -1.137 0.133 -1.409 0.409 -0.273 1.014 -0.084 1.35 0.421 0.336 0.506 0.277 1.137 -0.133 1.409zM8.037 14.719c-0.336 0.506 -0.94 0.694 -1.35 0.422 -0.409 -0.273 -0.469 -0.904 -0.133 -1.409 0.336 -0.506 0.94 -0.694 1.35 -0.422 0.409 0.273 0.469 0.904 0.133 1.409z',
  },
  windows: {
    color: 'light-dark(#0078d4, #4cc2ff)',
    d: 'M3 3h8.35v8.35H3ZM12.65 3H21v8.35h-8.35ZM3 12.65h8.35V21H3Zm9.65 0H21V21h-8.35Z',
  },
  linux: {
    evenOdd: true,
    d: 'M12 2.4C9.55 2.4 8 4.2 8 6.8C8 8.05 8.35 9.05 7.5 10.2C6.2 11.95 4.35 14.2 4.85 15.85C5.2 16.95 6.45 16.85 7.45 15.9C7.85 17.95 9.15 19.35 12 19.35C14.85 19.35 16.15 17.95 16.55 15.9C17.55 16.85 18.8 16.95 19.15 15.85C19.65 14.2 17.8 11.95 16.5 10.2C15.65 9.05 16 8.05 16 6.8C16 4.2 14.45 2.4 12 2.4ZM12 9.4C13.85 9.4 15.3 11.45 15.3 14.15C15.3 16.65 13.85 18.15 12 18.15C10.15 18.15 8.7 16.65 8.7 14.15C8.7 11.45 10.15 9.4 12 9.4Z',
  },
  mcp: {
    d: 'M13.572 1.8a3.536 3.536 0 0 0 -2.508 1.034L3.038 10.861a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l8.026 -8.026a2.117 2.117 0 0 1 3.01 0 2.117 2.117 0 0 1 0 3.01L9.101 12.825l-0.085 0.085a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l0.085 -0.083 5.976 -5.979a2.117 2.117 0 0 1 3.011 0l0.042 0.043a2.117 2.117 0 0 1 0 3.009l-7.259 7.259a1.666 1.666 0 0 0 0 2.342l1.49 1.49a0.71 0.71 0 0 0 1.003 0 0.71 0.71 0 0 0 0 -1.003l-1.49 -1.49a0.226 0.226 0 0 1 0 -0.335l7.259 -7.259a3.557 3.557 0 0 0 0 -5.015l-0.043 -0.043a3.536 3.536 0 0 0 -2.508 -1.035c-0.17 0 -0.341 0.017 -0.51 0.041a3.544 3.544 0 0 0 -0.994 -3.019A3.536 3.536 0 0 0 13.572 1.8m0 2.833a0.714 0.714 0 0 0 -0.501 0.208L7.134 10.776a3.558 3.558 0 0 0 0 5.017 3.558 3.558 0 0 0 5.017 0L18.086 9.858a0.71 0.71 0 0 0 0 -1.003 0.71 0.71 0 0 0 -1.003 0l-5.937 5.936a2.117 2.117 0 0 1 -3.009 0 2.117 2.117 0 0 1 0 -3.009l5.936 -5.937a0.71 0.71 0 0 0 0 -1.003 0.714 0.714 0 0 0 -0.501 -0.208',
  },
  'codex-plugin': {
    d: 'M19.721 9.92C20.132 8.379 19.734 6.667 18.525 5.458C17.316 4.25 15.604 3.851 14.063 4.262C12.934 3.135 11.252 2.625 9.6 3.067C7.949 3.51 6.747 4.793 6.333 6.333C4.793 6.747 3.509 7.949 3.067 9.6C2.625 11.252 3.135 12.934 4.262 14.063C3.851 15.604 4.25 17.316 5.458 18.525C6.667 19.734 8.379 20.133 9.921 19.721C11.049 20.848 12.732 21.359 14.383 20.916C16.034 20.474 17.236 19.19 17.65 17.65C19.19 17.236 20.474 16.034 20.916 14.383C21.359 12.732 20.848 11.05 19.721 9.921V9.92Z',
  },
}

const GLYPH_PLATFORM_ALIAS: Partial<Record<string, GlyphName>> = {
  api: 'code',
  cli: 'terminal',
  sdk: 'box',
  qr: 'qr',
}

export function PlatformIcon({
  platform,
  size = 16,
  monochrome = true,
}: {
  platform: PlatformKey | 'google-play' | 'testflight' | 'windows' | 'linux' | 'qr'
  size?: number
  monochrome?: boolean
}) {
  const alias = GLYPH_PLATFORM_ALIAS[platform]
  if (alias) return <Glyph name={alias} size={size} />
  const baseStyle = { flexShrink: 0, display: 'block' as const }
  const solid = SOLID_PLATFORMS[platform]
  if (solid) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
        style={!monochrome && solid.color ? { ...baseStyle, color: solid.color } : baseStyle}
      >
        <path d={solid.d} fillRule={solid.evenOdd ? 'evenodd' : undefined} />
      </svg>
    )
  }
  const shared = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none' as const,
    'aria-hidden': true as const,
  }
  if (platform === 'web') {
    return (
      <svg
        {...shared}
        stroke="currentColor"
        strokeWidth={1.65}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={monochrome ? baseStyle : { ...baseStyle, color: 'light-dark(#0284c7, #38bdf8)' }}
      >
        <circle cx={12} cy={12} r={9.2} />
        <ellipse cx={12} cy={12} rx={4.1} ry={9.2} />
        <path d="M3.4 9h17.2M3.4 15h17.2" />
      </svg>
    )
  }
  if (platform === 'macos') {
    return (
      <svg
        {...shared}
        stroke="currentColor"
        strokeWidth={1.65}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={baseStyle}
      >
        <rect x={3.2} y={4.5} width={17.6} height={11.8} rx={2.2} />
        <path d="M2 19h20" />
      </svg>
    )
  }
  if (platform === 'testflight') {
    return (
      <svg
        {...shared}
        style={monochrome ? baseStyle : { ...baseStyle, color: 'light-dark(#007aff, #38bdf8)' }}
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
          strokeWidth={2.2}
          strokeLinecap="round"
        />
        <circle cx={12} cy={12} r={2.2} fill="currentColor" />
      </svg>
    )
  }
  if (platform === 'google-play') {
    if (monochrome) {
      return (
        <svg
          {...shared}
          stroke="currentColor"
          strokeWidth={1.65}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={baseStyle}
        >
          <path d="M5 4.2 19 12 5 19.8V4.2Z" />
          <path d="m5.5 4.7 9 9.5M5.5 19.3l9-9.5" />
        </svg>
      )
    }
    return (
      <svg {...shared} style={baseStyle}>
        <path
          d="M4.5 3.5 14 12 4.5 20.5a1.5 1.5 0 0 1-.5-1.1V4.6c0-.4.2-.8.5-1.1Z"
          fill="#34A853"
        />
        <path d="M4.5 3.5 16.8 10.3 14 12 4.5 3.5Z" fill="#4285F4" />
        <path d="M4.5 20.5 14 12l2.8 1.7-12.3 6.8Z" fill="#EA4335" />
        <path d="m16.8 10.3 2.9 1.6c.4.2.4.8 0 1l-2.9 1.6L14 12l2.8-1.7Z" fill="#FBBC04" />
      </svg>
    )
  }
  return (
    <svg
      {...shared}
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      style={monochrome ? baseStyle : { ...baseStyle, color: 'light-dark(#c05836, #ee8b68)' }}
    >
      <path d="M12 12L12 2.5M12 12L16.55 4.12M12 12L20.23 7.25M12 12L21.1 12M12 12L20.23 16.75M12 12L16.55 19.88M12 12L12 21.5M12 12L7.45 19.88M12 12L3.77 16.75M12 12L2.9 12M12 12L3.77 7.25M12 12L7.45 4.12" />
      <circle cx={12} cy={12} r={1.9} fill="currentColor" stroke="none" />
    </svg>
  )
}

export function PlatformStatusGlyph({
  platform,
  status,
  size = 26,
}: {
  platform: PlatformKey | 'google-play' | 'testflight' | 'windows' | 'linux' | 'qr'
  status?: DeploymentStatus
  type?: DeploymentType
  size?: number
}) {
  const isBusy = status === 'building' || status === 'pending'
  const isError = status === 'error' || status === 'failed'

  // Ultra-clean rule: ZERO sub-badges (no ticks, no bolts, no arrows) on normal/ready platforms!
  // ONLY show an indicator when a build is actively loading/pending or errored.
  return (
    <span className="ds-badge-host" style={{ width: size, height: size, borderRadius: 999 }}>
      {isBusy ? (
        <svg
          width={size + 6}
          height={size + 6}
          viewBox="0 0 30 30"
          fill="none"
          className="ds-spin-linear"
          aria-hidden="true"
          style={{ position: 'absolute', inset: -3, pointerEvents: 'none' }}
        >
          <circle
            cx={15}
            cy={15}
            r={13}
            stroke="light-dark(rgba(217,119,6,0.22), rgba(251,191,36,0.22))"
            strokeWidth={1.8}
          />
          <path
            d="M15 2 A13 13 0 0 1 28 15"
            stroke="var(--ds-amber)"
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>
      ) : null}
      <span style={{ opacity: !status ? 0.36 : 1, display: 'inline-flex' }}>
        <PlatformIcon platform={platform} size={Math.round(size * 0.64)} />
      </span>
      {isError ? (
        <span
          className="ds-sub-badge"
          style={{ backgroundColor: 'var(--ds-error)', color: '#ffffff' }}
          aria-hidden="true"
        >
          <svg width={7} height={7} viewBox="0 0 12 12" fill="none">
            <path
              d="M6 2.8v3.8M6 9.1h.01"
              stroke="#ffffff"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          </svg>
        </span>
      ) : null}
    </span>
  )
}

export function PreviewStatusIcon({
  status,
  size = 15,
}: {
  status: 'published' | 'pending' | 'archived' | 'error' | 'open'
  size?: number
}) {
  // ZERO yellow or green dots on normal states!
  // ONLY show a visual indicator when actively loading/building or errored.
  if (status === 'pending') {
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
        <circle cx={10} cy={10} r={7} stroke="var(--ds-border-strong)" strokeWidth={1.8} />
        <path
          d="M10 3 A7 7 0 0 1 17 10"
          stroke="var(--ds-ink-secondary)"
          strokeWidth={2}
          strokeLinecap="round"
        />
      </svg>
    )
  }
  if (status === 'error') {
    return <Glyph name="alert" size={size} color="var(--ds-error)" />
  }
  return null
}
