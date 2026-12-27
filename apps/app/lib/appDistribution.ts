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
const DEV_SURFACE_SET = new Set<PlatformKey>([
  'mcp',
  'api',
  'cli',
  'sdk',
  'claude-plugin',
  'codex-plugin',
])

export function orderedAppPlatforms(
  platforms: readonly PlatformKey[],
  deployments?: ReadonlyArray<{ platform: PlatformKey }>,
): PlatformKey[] {
  const present = new Set<PlatformKey>(platforms)
  deployments?.forEach((d) => present.add(d.platform))
  const ordered = CANONICAL_PLATFORM_ORDER.filter((p) => present.has(p))
  for (const p of present) if (!ordered.includes(p)) ordered.push(p)
  return ordered
}

export const isOfficialStoreUrl = (kind: 'ios' | 'android', url?: string | null) =>
  Boolean(url && (kind === 'ios' ? APPLE_STORE_RE : GOOGLE_PLAY_RE).test(url))

export function isDirectMobileDownloadUrl(url?: string | null): boolean {
  const trimmed = url?.trim()
  if (!trimmed || APPLE_STORE_RE.test(trimmed) || GOOGLE_PLAY_RE.test(trimmed)) return false
  return DIRECT_MOBILE_DOWNLOAD_RE.test(trimmed)
}

export function sanitizeMobileMarkdownLinks(source: string): string {
  return source
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, label: string, url: string) =>
      isDirectMobileDownloadUrl(url) ? label : m,
    )
    .replace(/(^|[\s(])(https?:\/\/[^\s)]+)/g, (m, prefix: string, url: string) =>
      isDirectMobileDownloadUrl(url) ? `${prefix}available on Web or Mac` : m,
    )
}

export function resolveStoreUrl(
  app: Pick<AppItem, 'deployments'>,
  kind: 'ios' | 'android',
  overrideUrl?: string,
): string | null {
  if (isOfficialStoreUrl(kind, overrideUrl)) return overrideUrl!
  const url = app.deployments.find((d) => d.platform === kind)?.url
  return isOfficialStoreUrl(kind, url) ? url! : null
}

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

export const isDevSurfacePlatform = (platform: PlatformKey) => DEV_SURFACE_SET.has(platform)

export function devSurfaceCommand(slug: string, key: PlatformKey): string {
  const host = `https://${slug}.disposabl.dev`
  const cmds: Partial<Record<PlatformKey, string>> = {
    mcp: `${host}/mcp`,
    api: `${host}/api`,
    cli: `npx disposabl-cli ${slug}`,
    sdk: `bun add @disposabl/${slug}`,
    'claude-plugin': `claude mcp add ${slug} ${host}/mcp`,
    'codex-plugin': `codex mcp add ${slug} ${host}/mcp`,
  }
  return cmds[key] ?? host
}

export const findPlatformDeployment = (
  deployments: readonly AppDeployment[] | undefined,
  platform: PlatformKey,
) => deployments?.find((d) => d.platform === platform)
