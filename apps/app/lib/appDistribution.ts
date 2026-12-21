import type { AppDeployment, AppItem, PlatformKey } from './types'

export const CANONICAL_PLATFORM_ORDER: readonly PlatformKey[] = [
  'web',
  'ios',
  'android',
  'macos',
  'mcp',
  'api',
  'cli',
  'sdk',
  'claude-plugin',
  'codex-plugin',
]

export const PLATFORM_DISPLAY_NAMES: Record<PlatformKey, string> = {
  web: 'Web',
  ios: 'iOS',
  android: 'Android',
  macos: 'macOS',
  mcp: 'MCP',
  api: 'API',
  cli: 'CLI',
  sdk: 'SDK',
  'claude-plugin': 'Claude',
  'codex-plugin': 'Codex',
}

const APPLE_STORE_RE =
  /^https:\/\/(testflight\.apple\.com|beta\.itunes\.apple\.com|apps\.apple\.com)\//i
const GOOGLE_PLAY_RE = /^https:\/\/play\.google\.com\//i
const DIRECT_MOBILE_DOWNLOAD_RE =
  /(?:\/download(?:\?|$)|[?&]install=(?:ios|android|macos)\b|\.(?:ipa|apk)(?:[?#]|$)|^https?:\/\/(?:www\.)?appdrop\.app(?:\/|$))/i

export function orderedAppPlatforms(
  platforms: readonly PlatformKey[],
  deployments?: ReadonlyArray<{ platform: PlatformKey }>,
): PlatformKey[] {
  const present = new Set<PlatformKey>(platforms)
  if (deployments) {
    for (const dep of deployments) present.add(dep.platform)
  }
  const ordered = CANONICAL_PLATFORM_ORDER.filter((p) => present.has(p))
  for (const p of present) {
    if (!ordered.includes(p)) ordered.push(p)
  }
  return ordered
}

export function isOfficialStoreUrl(kind: 'ios' | 'android', url?: string | null): boolean {
  if (!url) return false
  return kind === 'ios' ? APPLE_STORE_RE.test(url) : GOOGLE_PLAY_RE.test(url)
}

export function isDirectMobileDownloadUrl(url?: string | null): boolean {
  if (!url) return false
  const trimmed = url.trim()
  if (APPLE_STORE_RE.test(trimmed) || GOOGLE_PLAY_RE.test(trimmed)) return false
  return DIRECT_MOBILE_DOWNLOAD_RE.test(trimmed)
}

/**
 * Strip direct mobile binary / sideload download hyperlinks (`.ipa`, `.apk`, `/download`,
 * `appdrop.app`, browser install handoffs) from Markdown on iOS & Android so mobile builds
 * strictly allow only official TestFlight / App Store / Google Play links.
 */
export function sanitizeMobileMarkdownLinks(source: string): string {
  return source
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (match, label: string, url: string) =>
      isDirectMobileDownloadUrl(url) ? label : match,
    )
    .replace(/(^|[\s(])(https?:\/\/[^\s)]+)/g, (match, prefix: string, url: string) =>
      isDirectMobileDownloadUrl(url) ? `${prefix}available on Web or Mac` : match,
    )
}

export function resolveStoreUrl(
  app: Pick<AppItem, 'deployments'>,
  kind: 'ios' | 'android',
  overrideUrl?: string,
): string | null {
  if (isOfficialStoreUrl(kind, overrideUrl)) return overrideUrl!
  const dep = app.deployments.find((d) => d.platform === kind)
  if (isOfficialStoreUrl(kind, dep?.url)) return dep!.url!
  return null
}

/**
 * Resolve a direct downloadable `.ipa` (iOS) or `.apk` (Android) artifact link
 * for users distributing or installing without a paid store account.
 */
export function resolveBinaryArtifactUrl(
  app: Pick<AppItem, 'slug' | 'deployments'>,
  kind: 'ios' | 'android',
  overrideUrl?: string,
): string {
  const ext = kind === 'ios' ? '.ipa' : '.apk'
  const dep = app.deployments.find((d) => d.platform === kind)
  const artifact = dep?.artifacts?.find((a) => a.url && a.name.toLowerCase().endsWith(ext))
  if (artifact?.url) return artifact.url
  if (overrideUrl && !isOfficialStoreUrl(kind, overrideUrl)) return overrideUrl
  if (dep?.url && !isOfficialStoreUrl(kind, dep.url)) return dep.url
  return `https://${app.slug}.disposabl.dev/download?platform=${kind}`
}

/** Web URL opened by native mobile apps so users get the full multi-option distribution sheet in the browser. */
export function browserInstallUrl(slug: string, target: 'ios' | 'android' | 'macos'): string {
  return `https://www.disposabl.dev/?tab=apps&app=${encodeURIComponent(slug)}&install=${target}`
}

export function isDevSurfacePlatform(platform: PlatformKey): boolean {
  return (
    platform === 'mcp' ||
    platform === 'api' ||
    platform === 'cli' ||
    platform === 'sdk' ||
    platform === 'claude-plugin' ||
    platform === 'codex-plugin'
  )
}

export function devSurfaceCommand(slug: string, key: PlatformKey): string {
  switch (key) {
    case 'mcp':
      return `https://${slug}.disposabl.dev/mcp`
    case 'api':
      return `https://${slug}.disposabl.dev/api`
    case 'cli':
      return `npx disposabl-cli ${slug}`
    case 'sdk':
      return `bun add @disposabl/${slug}`
    case 'claude-plugin':
      return `claude mcp add ${slug} https://${slug}.disposabl.dev/mcp`
    case 'codex-plugin':
      return `codex mcp add ${slug} https://${slug}.disposabl.dev/mcp`
    default:
      return `https://${slug}.disposabl.dev`
  }
}

export function findPlatformDeployment(
  deployments: readonly AppDeployment[] | undefined,
  platform: PlatformKey,
): AppDeployment | undefined {
  return deployments?.find((d) => d.platform === platform)
}
