export type AppIconMotif =
  | 'cloche'
  | 'chevron'
  | 'envelope'
  | 'prism'
  | 'compass'
  | 'layers'
  | 'spark'
  | 'orbit'
  | 'wave'
  | 'aperture'

export type AppIconPalette = {
  id: string
  bgStart: string
  bgEnd: string
  fg: string
  accent: string
}

export const APP_ICON_PALETTES: readonly AppIconPalette[] = [
  { id: 'ember', bgStart: '#FF725C', bgEnd: '#C93828', fg: '#FFFDF9', accent: '#FFD4C7' },
  { id: 'cobalt', bgStart: '#3B82F6', bgEnd: '#1D4ED8', fg: '#FFFFFF', accent: '#BFDBFE' },
  { id: 'emerald', bgStart: '#10B981', bgEnd: '#047857', fg: '#FFFFFF', accent: '#A7F3D0' },
  { id: 'indigo', bgStart: '#6366F1', bgEnd: '#4338CA', fg: '#FFFFFF', accent: '#C7D2FE' },
  { id: 'amber', bgStart: '#F59E0B', bgEnd: '#B45309', fg: '#FFFDF9', accent: '#FDE68A' },
  { id: 'teal', bgStart: '#14B8A6', bgEnd: '#0F766E', fg: '#FFFFFF', accent: '#99F6E4' },
  { id: 'rose', bgStart: '#F43F5E', bgEnd: '#BE123C', fg: '#FFFFFF', accent: '#FECDD3' },
  { id: 'obsidian', bgStart: '#272C38', bgEnd: '#11141C', fg: '#F8F5EF', accent: '#FF6B57' },
] as const

export const APP_ICON_MOTIFS: readonly AppIconMotif[] = [
  'prism',
  'layers',
  'spark',
  'compass',
  'orbit',
  'wave',
  'aperture',
  'cloche',
  'chevron',
  'envelope',
] as const

export type AppIconDesign = {
  palette: AppIconPalette
  motif: AppIconMotif
  gradientId: string
}

function hashString(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function keywordMotif(text: string): AppIconMotif | null {
  const lower = text.toLowerCase()
  if (/\b(chef|cook|recipe|kitchen|meal|dinner|food|cafe|coffee|bake|grocery)\b/.test(lower))
    return 'cloche'
  if (/\b(drift|race|racing|turbo|speed|nitro|rally|car|drive|moto|wanted|gta)\b/.test(lower))
    return 'chevron'
  if (/\b(inbox|mail|email|message|chat|note|letter|post|newsletter)\b/.test(lower))
    return 'envelope'
  if (/\b(map|travel|trip|explore|route|compass|guide|atlas|flight|hike)\b/.test(lower))
    return 'compass'
  if (/\b(music|audio|sound|beat|radio|podcast|wave|voice|synth|tempo)\b/.test(lower)) return 'wave'
  if (/\b(photo|camera|lens|film|video|studio|pixel|snap|gallery)\b/.test(lower)) return 'aperture'
  if (/\b(space|orbit|astro|star|planet|cosmic|solar|nova|launch)\b/.test(lower)) return 'orbit'
  if (/\b(ai|spark|magic|prompt|agent|brain|genius|idea)\b/.test(lower)) return 'spark'
  return null
}

function keywordPaletteIndex(text: string): number | null {
  const lower = text.toLowerCase()
  if (/\b(chef|cook|recipe|kitchen|dinner|food|coral|ember|fire)\b/.test(lower)) return 0
  if (/\b(drift|neon|cyber|synth|arcade|night|wanted)\b/.test(lower)) return 7
  if (/\b(inbox|mail|ocean|cloud|sky|water|focus)\b/.test(lower)) return 1
  if (/\b(plant|health|fit|garden|habit|money|finance|budget|leaf)\b/.test(lower)) return 2
  if (/\b(sun|gold|timer|coffee|amber|warm)\b/.test(lower)) return 4
  return null
}

export function resolveAppIconDesign(name: string, slug: string, variantOffset = 0): AppIconDesign {
  const key = `${slug || name || 'app'}`.trim().toLowerCase()
  const hash = hashString(key)
  const combined = `${name} ${slug.replace(/[-_]+/g, ' ')}`
  const basePaletteIdx = keywordPaletteIndex(combined) ?? hash % APP_ICON_PALETTES.length
  const paletteIdx =
    (((basePaletteIdx + variantOffset) % APP_ICON_PALETTES.length) + APP_ICON_PALETTES.length) %
    APP_ICON_PALETTES.length
  const kwMotif = variantOffset === 0 ? keywordMotif(combined) : null
  const baseMotifIdx = kwMotif
    ? APP_ICON_MOTIFS.indexOf(kwMotif)
    : (hash >>> 5) % APP_ICON_MOTIFS.length
  const motifIdx =
    (((baseMotifIdx + variantOffset) % APP_ICON_MOTIFS.length) + APP_ICON_MOTIFS.length) %
    APP_ICON_MOTIFS.length

  const safeId = (slug || 'app').replace(/[^a-z0-9]/gi, '').slice(0, 16) || 'app'
  return {
    palette: APP_ICON_PALETTES[paletteIdx]!,
    motif: APP_ICON_MOTIFS[motifIdx]!,
    gradientId: `dsp-ic-${safeId}-${paletteIdx}-${motifIdx}-${hash % 997}`,
  }
}

function motifSvgMarkup(motif: AppIconMotif, fg: string, accent: string): string {
  switch (motif) {
    case 'cloche':
      return [
        `<circle cx="32" cy="18" r="3" fill="${accent}"/>`,
        `<path d="M16 39a16 16 0 0 1 32 0H16Z" fill="${fg}"/>`,
        `<rect x="13" y="42" width="38" height="4.5" rx="2.25" fill="${accent}"/>`,
      ].join('')
    case 'chevron':
      return [
        `<path d="M18 44 32 18l14 26-14-7-14 7Z" fill="${fg}"/>`,
        `<path d="M24.5 46.5 32 34l7.5 12.5-7.5-3.2-7.5 3.2Z" fill="${accent}"/>`,
      ].join('')
    case 'envelope':
      return [
        `<rect x="14" y="19" width="36" height="26" rx="5.5" fill="${fg}"/>`,
        `<path d="M17.5 23.5 32 34.5l14.5-11" stroke="${accent}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
        `<circle cx="46" cy="20" r="4.5" fill="${accent}"/>`,
      ].join('')
    case 'compass':
      return [
        `<circle cx="32" cy="32" r="17" stroke="${accent}" stroke-width="3" fill="none"/>`,
        `<path d="M39.5 24.5 35 35l-10.5 4.5L29 29l10.5-4.5Z" fill="${fg}"/>`,
        `<circle cx="32" cy="32" r="2.4" fill="${accent}"/>`,
      ].join('')
    case 'layers':
      return [
        `<path d="M32 16 48 25 32 34 16 25 32 16Z" fill="${fg}"/>`,
        `<path d="M16 33.5 32 42.5 48 33.5" stroke="${accent}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
        `<path d="M16 41.5 32 50.5 48 41.5" stroke="${fg}" stroke-opacity="0.72" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
      ].join('')
    case 'spark':
      return [
        `<path d="M32 13c1.6 10.2 8.8 17.4 19 19-10.2 1.6-17.4 8.8-19 19-1.6-10.2-8.8-17.4-19-19 10.2-1.6 17.4-8.8 19-19Z" fill="${fg}"/>`,
        `<circle cx="46.5" cy="17.5" r="3.2" fill="${accent}"/>`,
      ].join('')
    case 'orbit':
      return [
        `<ellipse cx="32" cy="32" rx="19" ry="9.5" transform="rotate(-28 32 32)" stroke="${accent}" stroke-width="3.2" fill="none"/>`,
        `<circle cx="32" cy="32" r="8.5" fill="${fg}"/>`,
        `<circle cx="46" cy="23" r="3.4" fill="${fg}"/>`,
      ].join('')
    case 'wave':
      return [
        `<path d="M14 33c4.5-8 9.5-8 14 0s9.5 8 14 0 5.5-5 8-2" stroke="${fg}" stroke-width="4.4" stroke-linecap="round" fill="none"/>`,
        `<path d="M14 43c4.5-6 9.5-6 14 0s9.5 6 14 0 5.5-4 8-1.5" stroke="${accent}" stroke-width="3.4" stroke-linecap="round" fill="none"/>`,
        `<circle cx="24" cy="21" r="3.5" fill="${accent}"/>`,
      ].join('')
    case 'aperture':
      return [
        `<circle cx="32" cy="32" r="16.5" stroke="${fg}" stroke-width="3.4" fill="none"/>`,
        `<circle cx="32" cy="32" r="7" fill="${accent}"/>`,
        `<path d="M32 15.5 39 28M46.3 23.8 39 36.2M46.3 40.2 32 40.2M32 48.5 25 36M17.7 40.2 25 27.8M17.7 23.8 32 23.8" stroke="${fg}" stroke-width="2.4" stroke-linecap="round"/>`,
      ].join('')
    case 'prism':
    default:
      return [
        `<path d="M32 14 49 44H15L32 14Z" fill="${fg}"/>`,
        `<path d="M32 14 49 44H32V14Z" fill="${accent}" fill-opacity="0.55"/>`,
      ].join('')
  }
}

/** Generates a clean, self-contained 1024×1024 vector SVG app logo with zero external deps. */
export function buildAppIconSvg(name: string, slug: string, variantOffset = 0): string {
  const { palette, motif } = resolveAppIconDesign(name, slug, variantOffset)
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 64 64" fill="none">',
    '<defs>',
    '<linearGradient id="g" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">',
    `<stop offset="0%" stop-color="${palette.bgStart}"/>`,
    `<stop offset="100%" stop-color="${palette.bgEnd}"/>`,
    '</linearGradient>',
    '</defs>',
    '<rect width="64" height="64" fill="url(#g)"/>',
    '<rect x="1" y="1" width="62" height="62" rx="14" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="1.2"/>',
    motifSvgMarkup(motif, palette.fg, palette.accent),
    '</svg>',
  ].join('')
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const PACKAGE_NAME_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){1,7}$/

function cleanPackageSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 48)
  if (!cleaned) return fallback
  return /^[a-z]/.test(cleaned) ? cleaned : `a${cleaned}`
}

export function deriveAppSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join('-') || 'my-app'
  )
}

export function deriveDefaultPackageName(appName: string, owner?: string | null): string {
  const ownerSeg = cleanPackageSegment(owner ?? '', 'disposabl')
  const appSeg = cleanPackageSegment(deriveAppSlug(appName), 'app')
  return `com.${ownerSeg}.${appSeg}`
}

export function isValidPackageName(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized.length > 0 && normalized.length <= 150 && PACKAGE_NAME_RE.test(normalized)
}
