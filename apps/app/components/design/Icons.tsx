import { createElement, type ReactNode } from 'react'
import type { DeploymentStatus, DeploymentType, PlatformKey } from '../../lib/types'
import { cn } from '@disposabl/kit/client/ui/utils'

const GLYPHS = {
  home: 't:M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6.5h-5V21H4a1 1 0 0 1-1-1v-9.5Z',
  chat: 't:M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.3A8.5 8.5 0 1 1 21 11.5Z|M8.5 10.25h7M8.5 13.75h4.5',
  apps: 't:R 3.5 3.5 7 7 2|t:R 13.5 3.5 7 7 2|t:R 3.5 13.5 7 7 2|t:R 13.5 13.5 7 7 2',
  guides: 't:C 12 12 9|s:M10 8.5 16 12l-6 3.5V8.5Z',
  sparkle: 'o18*:M12 2.5 14.4 9.6 21.5 12 14.4 14.4 12 21.5 9.6 14.4 2.5 12 9.6 9.6Z',
  plus: 'M12 5v14M5 12h14',
  send: 'w2.1:M12 19V5M6 11l6-6 6 6',
  mic: 't:R 9 3 6 11 3|M5.5 10.5a6.5 6.5 0 0 0 13 0M12 17v4M8.5 21h7',
  stop: 's:R 6.5 6.5 11 11 2.5',
  steer: 'M7 18V9a4 4 0 0 1 4-4h7M14 2l4 3-4 3',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  attach:
    'm21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 1 1 5.7 5.7l-9.2 9.2a2 2 0 1 1-2.8-2.8l8.5-8.5',
  copy: 'R 9 9 11 11 2.5|M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  check: 'w2.2:m5 12.5 4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  search: 'C 11 11 7|m20 20-3.8-3.8',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8|C 16 7 2.2|C 10 17 2.2',
  user: 'C 12 8 4|M4 20a8 6.5 0 0 1 16 0',
  share: 'M12 3v12M7.5 7.5 12 3l4.5 4.5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
  external: 'M7 17 17 7M9 7h8v8',
  split: 'R 3 4 18 16 3|M12 4v16|f:R 12 4 9 16 2',
  'split-v': 'R 3 4 18 16 3|M3 12h18',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  back: 'm15 18-6-6 6-6',
  'chevron-right': 'm9 6 6 6-6 6',
  'chevron-down': 'm6 9 6 6 6-6',
  more: 's:C 6 12 1.6|s:C 12 12 1.6|s:C 18 12 1.6',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6',
  lock: 'R 5 11 14 10 2.5|M8 11V7a4 4 0 0 1 8 0v4',
  plug: 'M12 22v-5M9 8V2M15 8V2M7 8h10v3a5 5 0 0 1-10 0V8Z',
  github:
    's:M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.35 9.35 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z',
  convex:
    's:M12 3a9 9 0 0 1 8 4.8l-3.6 2.1A5 5 0 0 0 12 7a5 5 0 0 0-4.9 4.1L3.1 10A9 9 0 0 1 12 3Z|o70s:M20.9 14A9 9 0 0 1 12 21a9 9 0 0 1-8-4.8l3.6-2.1A5 5 0 0 0 12 17a5 5 0 0 0 4.9-4.1l4 1.1Z',
  qr: 'R 3 3 7 7 1.5|R 14 3 7 7 1.5|R 3 14 7 7 1.5|M14 14h3v3h-3zM19 14h2v2M14 19h2v2M19 19h2v2',
  sun: 'C 12 12 4|M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41',
  moon: 'M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  play: 's:M7 5.5 19 12 7 18.5V5.5Z',
  pause: 's:R 6 5 4 14 1.5|s:R 14 5 4 14 1.5',
  branch: 'C 6 6 2.5|C 18 6 2.5|C 6 18 2.5|M6 8.5v7M18 8.5c0 4-3 5.5-12 5.5',
  bolt: 'o22:M13 2 4 14h7l-1 8 9-12h-7l1-8Z',
  box: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z|M4 7.5 12 12 20 7.5M12 12v9',
  download: 'M12 3v12M7.5 10.5 12 15l4.5-4.5M5 20h14',
  laptop: 'R 4 5 16 11 2|M2 19h20',
  phone: 'R 6 2.5 12 19 3|M10 18h4',
  code: 'm8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  terminal: 'R 3 5 18 14 2.5|m7 9 3 3-3 3M13 15h4',
  meal: 'M4 3v7a3 3 0 0 0 6 0V3M7 3v18M17 3v18M17 3c2.5 1.5 3.5 4.5 3.5 7H17',
  flame:
    'o16:M12 3c2.5 3 6 5.8 6 10a6 6 0 1 1-12 0c0-2.1.9-4 2.2-5.4.2 1.7 1.3 2.6 2.3 2.9-.5-2.6.2-5.2 1.5-7.5Z',
  receipt: 'M5 3h14v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21V3ZM8.5 8.5h7M8.5 12.5h5',
  palette:
    'M12 3a9 9 0 0 0 0 18h1.5a2.5 2.5 0 0 0 0-5H12a2 2 0 0 1 0-4h4.5A4.5 4.5 0 0 0 21 7.5 4.5 4.5 0 0 0 16.5 3H12Z|sf:C 7.5 10.5 1|sf:C 10.5 7 1',
  sidebar: 'R 3 4 18 16 3|M9 4v16',
  'arrow-down': 'M12 5v14M6 13l6 6 6-6',
  info: 'C 12 12 9|M12 11v5M12 8h.01',
  alert: 'C 12 12 9|M12 8v4.5M12 16h.01',
  clock: 'C 12 12 9|M12 7v5l3.5 2',
  flag: 'M5 21V4m0 0h11l-1.5 4.5L16 13H5',
  gift: 't:R 3.5 8.5 17 4 1|M5.5 12.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-7.5M12 8.5V21|M12 8.5H8.5a2 2 0 1 1 0-4c2.2 0 3.5 4 3.5 4Zm0 0h3.5a2 2 0 1 0 0-4c-2.2 0-3.5 4-3.5 4Z',
  shield: 't:M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z|m9.2 12.2 2 2 3.8-4',
  credit:
    't:C 12 12 8.5|M12 7.5v9m2.6-6.8c0-1-1.1-1.7-2.6-1.7s-2.6.7-2.6 1.7c0 2.2 5.2 1.1 5.2 3.4 0 1-1.1 1.8-2.6 1.8s-2.6-.7-2.6-1.8',
  wifi: 'M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0|s:C 12 19.5 1',
  usb: 'M12 21V5m0 0-3 3m3-3 3 3M12 14l-4.5-2.5V9.5M12 12.5l4.5-2V8.5|s:C 12 19.5 1.5|s:C 7.5 8.5 1.2|s:R 15.4 6.8 2.2 2.2 0.4',
  'device-install': 't:R 5.5 2.5 13 19 3|M12 8v6.5m-2.8-2.6L12 14.7l2.8-2.8',
  eye: 'M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12Z|C 12 12 2.7',
  globe: 'C 12 12 9|M3.5 9h17M3.5 15h17M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18',
  crosshair: 'C 12 12 7.5|M12 2.5v3.2M12 18.3v3.2M2.5 12h3.2M18.3 12h3.2|s:C 12 12 1.4',
  tablet: 't:R 4.5 2.5 15 19 2.5|s:C 12 18.2 0.9',
} as const

export type GlyphName = keyof typeof GLYPHS
type PlatKey = PlatformKey | 'google-play' | 'testflight' | 'windows' | 'linux' | 'qr'

const PLAT_TINT: Partial<Record<PlatKey, string>> = {
  android: 'text-[light-dark(#1e8e3e,#3ddc84)]',
  windows: 'text-[light-dark(#0078d4,#4cc2ff)]',
  web: 'text-[light-dark(#0284c7,#38bdf8)]',
  testflight: 'text-[light-dark(#007aff,#38bdf8)]',
  'claude-plugin': 'text-[light-dark(#c05836,#ee8b68)]',
}

const PLATFORMS: Record<string, string> = {
  ios: 's~M12.129 7.662c-0.806 0 -2.053 -0.916 -3.366 -0.884 -1.734 0.023 -3.324 1.006 -4.217 2.562 -1.799 3.124 -0.464 7.738 1.291 10.277 0.861 1.236 1.877 2.626 3.223 2.583 1.292 -0.055 1.776 -0.839 3.345 -0.839 1.556 0 1.998 0.839 3.366 0.806 1.391 -0.022 2.275 -1.258 3.125 -2.506 0.983 -1.435 1.391 -2.826 1.413 -2.903 -0.033 -0.011 -2.705 -1.038 -2.737 -4.128 -0.022 -2.584 2.108 -3.82 2.207 -3.875 -1.215 -1.776 -3.08 -1.975 -3.731 -2.02 -1.7 -0.133 -3.124 0.926 -3.919 0.926zM15.001 5.056c0.717 -0.86 1.19 -2.063 1.058 -3.256 -1.026 0.044 -2.263 0.684 -3.002 1.545 -0.663 0.762 -1.236 1.987 -1.082 3.157 1.137 0.088 2.308 -0.585 3.025 -1.446',
  android:
    'e~M22.168 17.519q-0.01 -0.063 -0.02 -0.125a10.255 10.255 0 0 0 -1.023 -3.062 10.368 10.368 0 0 0 -0.747 -1.219 10.3 10.3 0 0 0 -1.128 -1.329 10.305 10.305 0 0 0 -1.816 -1.44q0.006 -0.01 0.012 -0.02 0.31 -0.535 0.62 -1.07l0.606 -1.045a534.787 534.787 0 0 0 0.435 -0.751q0.052 -0.089 0.082 -0.184a0.945 0.945 0 0 0 -0.088 -0.773 0.935 0.935 0 0 0 -0.326 -0.325 0.949 0.949 0 0 0 -0.4 -0.129 0.949 0.949 0 0 0 -0.322 0.028 0.939 0.939 0 0 0 -0.572 0.437q-0.218 0.375 -0.435 0.751l-0.606 1.045c-0.206 0.357 -0.413 0.713 -0.62 1.07q-0.034 0.058 -0.068 0.117c-0.031 -0.012 -0.062 -0.025 -0.094 -0.037 -1.138 -0.434 -2.373 -0.672 -3.664 -0.672q-0.053 0 -0.106 0.001A10.259 10.259 0 0 0 8.609 9.357q-0.178 0.062 -0.353 0.131 -0.032 -0.055 -0.063 -0.109 -0.31 -0.535 -0.62 -1.07l-0.606 -1.045a594.283 594.283 0 0 1 -0.435 -0.751A0.939 0.939 0 0 0 5.638 6.048a0.935 0.935 0 0 0 -0.4 0.129 0.938 0.938 0 0 0 -0.428 0.567 0.943 0.943 0 0 0 0.095 0.714l0.435 0.751 0.606 1.045c0.206 0.357 0.413 0.713 0.62 1.07 0.001 0.003 0.003 0.006 0.005 0.009a10.341 10.341 0 0 0 -1.833 1.452 10.368 10.368 0 0 0 -1.128 1.329 10.219 10.219 0 0 0 -0.747 1.219 10.259 10.259 0 0 0 -1.023 3.062 10.305 10.305 0 0 0 -0.079 0.576h20.464a10.436 10.436 0 0 0 -0.059 -0.451zM17.316 15.139c-0.409 0.273 -1.014 0.084 -1.35 -0.421 -0.336 -0.506 -0.277 -1.137 0.133 -1.409 0.409 -0.273 1.014 -0.084 1.35 0.421 0.336 0.506 0.277 1.137 -0.133 1.409zM8.037 14.719c-0.336 0.506 -0.94 0.694 -1.35 0.422 -0.409 -0.273 -0.469 -0.904 -0.133 -1.409 0.336 -0.506 0.94 -0.694 1.35 -0.422 0.409 0.273 0.469 0.904 0.133 1.409z',
  windows: 's~M3 3h8.35v8.35H3ZM12.65 3H21v8.35h-8.35ZM3 12.65h8.35V21H3Zm9.65 0H21V21h-8.35Z',
  linux:
    'e~M12 2.4C9.55 2.4 8 4.2 8 6.8C8 8.05 8.35 9.05 7.5 10.2C6.2 11.95 4.35 14.2 4.85 15.85C5.2 16.95 6.45 16.85 7.45 15.9C7.85 17.95 9.15 19.35 12 19.35C14.85 19.35 16.15 17.95 16.55 15.9C17.55 16.85 18.8 16.95 19.15 15.85C19.65 14.2 17.8 11.95 16.5 10.2C15.65 9.05 16 8.05 16 6.8C16 4.2 14.45 2.4 12 2.4ZM12 9.4C13.85 9.4 15.3 11.45 15.3 14.15C15.3 16.65 13.85 18.15 12 18.15C10.15 18.15 8.7 16.65 8.7 14.15C8.7 11.45 10.15 9.4 12 9.4Z',
  mcp: 's~M13.572 1.8a3.536 3.536 0 0 0 -2.508 1.034L3.038 10.861a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l8.026 -8.026a2.117 2.117 0 0 1 3.01 0 2.117 2.117 0 0 1 0 3.01L9.101 12.825l-0.085 0.085a0.71 0.71 0 0 0 0 1.003 0.71 0.71 0 0 0 1.003 0l0.085 -0.083 5.976 -5.979a2.117 2.117 0 0 1 3.011 0l0.042 0.043a2.117 2.117 0 0 1 0 3.009l-7.259 7.259a1.666 1.666 0 0 0 0 2.342l1.49 1.49a0.71 0.71 0 0 0 1.003 0 0.71 0.71 0 0 0 0 -1.003l-1.49 -1.49a0.226 0.226 0 0 1 0 -0.335l7.259 -7.259a3.557 3.557 0 0 0 0 -5.015l-0.043 -0.043a3.536 3.536 0 0 0 -2.508 -1.035c-0.17 0 -0.341 0.017 -0.51 0.041a3.544 3.544 0 0 0 -0.994 -3.019A3.536 3.536 0 0 0 13.572 1.8m0 2.833a0.714 0.714 0 0 0 -0.501 0.208L7.134 10.776a3.558 3.558 0 0 0 0 5.017 3.558 3.558 0 0 0 5.017 0L18.086 9.858a0.71 0.71 0 0 0 0 -1.003 0.71 0.71 0 0 0 -1.003 0l-5.937 5.936a2.117 2.117 0 0 1 -3.009 0 2.117 2.117 0 0 1 0 -3.009l5.936 -5.937a0.71 0.71 0 0 0 0 -1.003 0.714 0.714 0 0 0 -0.501 -0.208',
  'codex-plugin':
    's~M19.721 9.92C20.132 8.379 19.734 6.667 18.525 5.458C17.316 4.25 15.604 3.851 14.063 4.262C12.934 3.135 11.252 2.625 9.6 3.067C7.949 3.51 6.747 4.793 6.333 6.333C4.793 6.747 3.509 7.949 3.067 9.6C2.625 11.252 3.135 12.934 4.262 14.063C3.851 15.604 4.25 17.316 5.458 18.525C6.667 19.734 8.379 20.133 9.921 19.721C11.049 20.848 12.732 21.359 14.383 20.916C16.034 20.474 17.236 19.19 17.65 17.65C19.19 17.236 20.474 16.034 20.916 14.383C21.359 12.732 20.848 11.05 19.721 9.921V9.92Z',
  web: 't~C 12 12 9.2|E 12 12 4.1 9.2|M3.4 9h17.2M3.4 15h17.2',
  macos: 't~R 3.2 4.5 17.6 11.8 2.2|M2 19h20',
  testflight: 't~so35:C 12 12 9|w2.2:M12 12 12 4.5M12 12 18.5 15.8M12 12 5.5 15.8|s:C 12 12 2.2',
  'google-play': 't~M5 4.2 19 12 5 19.8V4.2Z|m5.5 4.7 9 9.5M5.5 19.3l9-9.5',
  'claude-plugin':
    't~M12 12L12 2.5M12 12L16.55 4.12M12 12L20.23 7.25M12 12L21.1 12M12 12L20.23 16.75M12 12L16.55 19.88M12 12L12 21.5M12 12L7.45 19.88M12 12L3.77 16.75M12 12L2.9 12M12 12L3.77 7.25M12 12L7.45 4.12|s:C 12 12 1.9',
}
const ALIAS: Record<string, GlyphName> = { api: 'code', cli: 'terminal', sdk: 'box', qr: 'qr' }
const PLAY =
  '#34A853~M4.5 3.5 14 12 4.5 20.5a1.5 1.5 0 0 1-.5-1.1V4.6c0-.4.2-.8.5-1.1Z|#4285F4~M4.5 3.5 16.8 10.3 14 12 4.5 3.5Z|#EA4335~M4.5 20.5 14 12l2.8 1.7-12.3 6.8Z|#FBBC04~m16.8 10.3 2.9 1.6c.4.2.4.8 0 1l-2.9 1.6L14 12l2.8-1.7Z'
const SPIN = 'animate-spin motion-reduce:animate-none'
const BADGE =
  'pointer-events-none absolute -right-0.5 -bottom-0.5 inline-flex h-[11px] w-[11px] items-center justify-center rounded-full bg-destructive text-white ring-[1.5px] ring-background'
const HOST = 'relative inline-flex shrink-0 items-center justify-center rounded-full'
const STROKE_BASE = { strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round' }

function tokens(def: string, stroke: string, filled: boolean) {
  return def.split('|').map((tok, key) => {
    const idx = tok.indexOf(':')
    const [m, spec] = idx > 0 ? [tok.slice(0, idx), tok.slice(idx + 1)] : ['', tok]
    if (m === 'f' && !filled) return null
    const op = m.startsWith('o')
    const p: Record<string, unknown> = { key }
    if (m === 't')
      Object.assign(p, { fill: filled ? stroke : 'none', fillOpacity: filled ? 0.16 : 0 })
    else if (m === 's' || m === 'sf' || m === 'f' || op) p.fill = stroke
    if (m === 'f') p.fillOpacity = 0.22
    else if (op) p.fillOpacity = m.endsWith('*') && filled ? 1 : +m.slice(1, 3) / 100
    if (m === 's' || m === 'f' || m.endsWith('s')) p.stroke = 'none'
    if (m.startsWith('w')) p.strokeWidth = +m.slice(1)
    if (m === 'so35') p.strokeOpacity = 0.35
    const k = spec[0]
    if (k === 'C' || k === 'R' || k === 'E') {
      const [a, b, c, d, e] = spec.slice(2).split(' ').map(Number)
      if (k === 'C') return createElement('circle', { ...p, cx: a, cy: b, r: c })
      if (k === 'E') return createElement('ellipse', { ...p, cx: a, cy: b, rx: c, ry: d })
      return createElement('rect', { ...p, x: a, y: b, width: c, height: d, rx: e })
    }
    return createElement('path', { ...p, d: spec })
  })
}

const svg = (
  size: number,
  ch: ReactNode,
  o?: { vb?: string; fill?: string; stroke?: string; cls?: string },
) =>
  createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: o?.vb ?? '0 0 24 24',
      fill: o?.fill ?? 'none',
      'aria-hidden': true,
      className: cn('block shrink-0', o?.cls),
      ...(o?.stroke ? { stroke: o.stroke, ...STROKE_BASE } : null),
    },
    ch,
  )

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
  return svg(size, tokens(GLYPHS[name], stroke, filled), { stroke })
}

export function PlatformIcon({
  platform,
  size = 16,
  monochrome = true,
}: {
  platform: PlatKey
  size?: number
  monochrome?: boolean
}) {
  if (ALIAS[platform]) return <Glyph name={ALIAS[platform]!} size={size} />
  if (platform === 'google-play' && !monochrome) {
    return svg(
      size,
      PLAY.split('|').map((s) => {
        const [fill, d] = s.split('~')
        return <path key={fill} d={d} fill={fill} />
      }),
    )
  }
  const [kind, def] = (PLATFORMS[platform] ?? PLATFORMS['claude-plugin']!).split('~')
  const cls = !monochrome ? PLAT_TINT[platform] : undefined
  const o = cls ? { cls } : undefined
  if (kind !== 't')
    return svg(size, <path d={def} fillRule={kind === 'e' ? 'evenodd' : undefined} />, {
      ...o,
      fill: 'currentColor',
    })
  return svg(size, tokens(def!, 'currentColor', false), { ...o, stroke: 'currentColor' })
}

const spinRing = (size: number, track: string, arc: string, op?: number, cls?: string) =>
  svg(
    size,
    <>
      <circle cx={12} cy={12} r={9.5} stroke={track} strokeOpacity={op} strokeWidth={1.8} />
      <path d="M12 2.5 A9.5 9.5 0 0 1 21.5 12" stroke={arc} strokeWidth={2} strokeLinecap="round" />
    </>,
    { cls: cn(SPIN, cls) },
  )

export function PlatformStatusGlyph({
  platform,
  status,
  size = 26,
}: {
  platform: PlatKey
  status?: DeploymentStatus
  type?: DeploymentType
  size?: number
}) {
  const busy = status === 'building' || status === 'pending'
  const err = status === 'error' || status === 'failed'
  return (
    <span className={HOST} style={{ width: size, height: size }}>
      {busy
        ? spinRing(
            size + 6,
            'var(--warning)',
            'var(--warning)',
            0.22,
            'pointer-events-none absolute -inset-[3px]',
          )
        : null}
      <span className={cn('inline-flex', !status && 'opacity-[0.36]')}>
        <PlatformIcon platform={platform} size={Math.round(size * 0.64)} />
      </span>
      {err ? (
        <span className={BADGE} aria-hidden="true">
          {svg(
            7,
            <path
              d="M6 2.8v3.8M6 9.1h.01"
              stroke="#ffffff"
              strokeWidth={2.2}
              strokeLinecap="round"
            />,
            { vb: '0 0 12 12' },
          )}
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
  if (status === 'pending') return spinRing(size, 'var(--input)', 'var(--muted-foreground)')
  return status === 'error' ? <Glyph name="alert" size={size} color="var(--destructive)" /> : null
}
