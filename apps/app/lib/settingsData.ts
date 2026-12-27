export type SecretTarget = 'github' | 'convex' | 'both'
export type SecretCategory = 'auth' | 'system' | 'custom'

const SYSTEM_APP_SECRETS = new Set([
  'CONVEX_DEPLOY_KEY',
  'CONVEX_DEPLOY_KEY_PREVIEW',
  'OTA_SIGNING_KEY_PEM',
  'OTA_PUBLIC_KEY_PEM',
  'DISPOSABL_FEEDBACK_KEY',
  'APP_STORE_CONNECT_ISSUER_ID',
  'APP_STORE_CONNECT_KEY_ID',
  'APP_STORE_CONNECT_PRIVATE_KEY',
  'APP_STORE_ISSUER_ID',
  'APP_STORE_KEY_ID',
  'APP_STORE_PRIVATE_KEY',
  'IOS_DISTRIBUTION_P12_BASE64',
  'IOS_DISTRIBUTION_P12_PASSWORD',
  'MACOS_DEVELOPER_ID_P12_BASE64',
  'MACOS_DEVELOPER_ID_P12_PASSWORD',
  'MACOS_SIGNING_IDENTITY',
  'ANDROID_KEYSTORE_BASE64',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEY_ALIAS',
  'GOOGLE_SERVICES_JSON',
  'GOOGLE_PLAY_SERVICE_ACCOUNT',
])

const AUTH_APP_SECRETS = new Set([
  'AUTH_APPLE_CLIENT_ID',
  'AUTH_APPLE_TEAM_ID',
  'AUTH_APPLE_KEY_ID',
  'AUTH_APPLE_PRIVATE_KEY',
  'AUTH_GOOGLE_CLIENT_ID',
  'AUTH_GOOGLE_CLIENT_SECRET',
])

export function classifyAppSecret(name: string): SecretCategory {
  if (SYSTEM_APP_SECRETS.has(name)) return 'system'
  if (AUTH_APP_SECRETS.has(name)) return 'auth'
  return 'custom'
}

export function extractAppleKeyIdFromFilename(fileName?: string): string | null {
  if (!fileName) return null
  const base = fileName.trim().split(/[/\\]/).pop() ?? ''
  return /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(base)?.[1]?.toUpperCase() ?? null
}

export function extractGoogleFromJson(
  raw: string,
): { clientId: string; clientSecret: string } | null {
  try {
    const parsed = JSON.parse(raw.trim()) as Record<string, unknown>
    const block =
      (parsed?.web && typeof parsed.web === 'object'
        ? (parsed.web as Record<string, unknown>)
        : null) ??
      (parsed?.installed && typeof parsed.installed === 'object'
        ? (parsed.installed as Record<string, unknown>)
        : null) ??
      parsed
    const clientId = typeof block?.client_id === 'string' ? block.client_id.trim() : ''
    const clientSecret = typeof block?.client_secret === 'string' ? block.client_secret.trim() : ''
    return clientId.length >= 8 && clientSecret.length >= 8 ? { clientId, clientSecret } : null
  } catch {
    return null
  }
}

export function settingsErrorMessage(
  err: unknown,
  fallback = 'Could not save settings. Please try again.',
): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const d = (err as { data: unknown }).data
    if (typeof d === 'string' && d.trim()) return d.trim()
  }
  if (err instanceof Error && err.message) {
    return err.message.replace(/^Uncaught ConvexError:\s*/i, '').trim() || fallback
  }
  return fallback
}

export function maskClientId(id: string): string {
  const clean = id.trim()
  return clean.length <= 24 ? clean : `${clean.slice(0, 12)}…${clean.slice(-10)}`
}
