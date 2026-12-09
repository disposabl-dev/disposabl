// Design tokens ported from Exact (disposabl-dev/disposabl).
//
// Sources: apps/apps/assets/landing/landing.css:2-7 (paper/ink/muted/line/
// surface/coral), apps/apps/app.contract (workspaceGround, sidebar, CTAs),
// apps/apps/workspace.contract:67-68 (primary CTA), apps/apps/app-detail.contract:99-112
// (app-detail primary/publish/danger), apps/apps/onboarding.contract:140 (pay),
// apps/apps/app-sources.ts:8 + app-list.ts (tile palette).
//
// Every color is a CSS light-dark() string, usable directly in One.CSSProperties.
// No DOM/React imports: safe to import from pure tests.

/** Build a CSS light-dark() pair: ld('#ffffff', '#000000') -> 'light-dark(#ffffff, #000000)'. */
export function ld(light: string, dark: string): string {
  return `light-dark(${light}, ${dark})`
}

export const TOKENS = {
  paper: ld('#f8f5ef', '#000000'),
  ink: ld('#101a32', '#f8f5ef'),
  muted: ld('#565d6c', '#a3a8b8'),
  line: ld('#dcd5ca', '#26262a'),
  lineSubtle: ld('#e7e1d7', '#19191c'),
  surface: ld('#fefdfb', '#09090b'),
  surfaceSubtle: ld('#f1ece3', '#111114'),
  coral: ld('#d94f3b', '#ff6b57'),

  workspaceGround: ld('#f8f7f5', '#000000'),
  sidebar: ld('#f2f0eb', '#000000'),

  // Workspace primary CTA (workspace.contract PrimaryCtaButton).
  primaryCtaBg: ld('#1b2724', '#dfebe2'),
  primaryCtaText: ld('#ffffff', '#18251f'),

  // App-detail publish button (app-detail.contract AppBtnPublish).
  publishBg: ld('#15803d', '#22c55e'),
  publishText: ld('#ffffff', '#052e16'),
  publish: ld('#15803d', '#22c55e'),

  // App-detail discard/danger button.
  dangerBg: ld('#fef2f2', '#2a1111'),
  dangerText: ld('#b91c1c', '#fca5a5'),

  // Android solid surfaces (no glass): composer/pills on Android.
  androidSolid: ld('#efedf1', '#1e2024'),

  // Onboarding pay button.
  onboardingPayBg: ld('#ed9b81', '#f1a38a'),
  onboardingPayText: ld('#101a32', '#101a32'),
  onboardingPay: ld('#ed9b81', '#f1a38a'),
} as const

export type TokenName = keyof typeof TOKENS

/**
 * Accent choices. Exact (apps/apps/app.contract:89) maps ids only to host
 * system tokens, with no hex values in the repo:
 *   emerald -> -exact-system-green, coral -> -exact-system-red,
 *   iris -> -exact-system-indigo, amber -> -exact-system-orange,
 *   cobalt (default/fallback) -> -exact-system-blue.
 * Hexes below are the matching Apple system colors, chosen for One.
 */
export const ACCENTS = {
  cobalt: '#007AFF',
  emerald: '#34C759',
  coral: '#FF3B30',
  iris: '#5856D6',
  amber: '#FF9500',
} as const

export type AccentKey = keyof typeof ACCENTS

/** App-tile background cycle, hashed by slug in Exact (app-sources.ts:8). */
export const TILE_PALETTE = {
  light: ['#dce7d8', '#dfe4f6', '#f3e4eb', '#f1e5d1', '#d9e9e7'],
  dark: ['#304037', '#343b59', '#4b3441', '#493d31', '#2b4542'],
} as const

export const RADII = {
  pill: 999,
  card: 14,
  control: 12,
  field: 10,
  dialog: 22,
  dialogAndroid: 28,
} as const

export const CONTENT_WIDTHS = {
  chat: '52rem',
  detail: '46rem',
  library: '48rem',
  legal: '46rem',
  changelog: '52rem',
  onboarding: '60rem',
} as const
