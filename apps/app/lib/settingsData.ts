import type { AppItem } from './types'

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

export type AppSettingsSecretItem = {
  _id: string
  name: string
  target: SecretTarget
  category: SecretCategory
}

export type AppSettingsPayload = {
  app: {
    _id: string
    name: string
    slug: string
    packageName: string
    githubOwner: string
    githubRepoName: string
    platforms: string[]
    hasAuthentication: boolean
    convexSiteUrl?: string
    oauthOrigin: string
    usesConvexSiteCallback: boolean
  }
  callbacks: {
    appleDomain: string
    appleReturnUrl: string
    googleRedirectUri: string
  }
  accountConnections: {
    apple: {
      teamId: string
      keyId: string
      defaultServicesId?: string
    } | null
    google: { clientId: string } | null
    appleStore: boolean
    playStore: boolean
  }
  auth: {
    apple: {
      enabled: boolean
      servicesId?: string
      usesAccountDefault: boolean
      hasAppKey?: boolean
      ready: boolean
      missingReason?: string
    }
    google: {
      enabled: boolean
      mode: 'account' | 'custom'
      clientId?: string
      hasSecret: boolean
      ready: boolean
      missingReason?: string
    }
  }
  secrets: AppSettingsSecretItem[]
}

export type AccountAuthDetails = {
  appleAuth: {
    teamId: string
    keyId: string
    defaultServicesId?: string
    updatedAt: number
  } | null
  googleAuth: {
    clientId: string
    updatedAt: number
  } | null
}

export type AccountStoreDetails = {
  apple: {
    issuerId: string
    hasMacos: boolean
    macosExpiresAt?: number
  } | null
  play: {
    clientEmail: string
  } | null
}

export function extractAppleKeyIdFromFilename(fileName?: string): string | null {
  if (!fileName) return null
  const base = fileName.trim().split(/[/\\]/).pop() ?? ''
  const match = /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(base)
  return match?.[1]?.toUpperCase() ?? null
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
    if (clientId.length >= 8 && clientSecret.length >= 8) {
      return { clientId, clientSecret }
    }
    return null
  } catch {
    return null
  }
}

export function settingsErrorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'data' in err) {
    const d = (err as { data: unknown }).data
    if (typeof d === 'string' && d.trim()) return d.trim()
  }
  if (err instanceof Error && err.message) return err.message
  return 'Could not save settings. Please try again.'
}

export function maskClientId(id: string): string {
  const clean = id.trim()
  if (clean.length <= 24) return clean
  return `${clean.slice(0, 12)}…${clean.slice(-10)}`
}

export function getDemoAppSettingsPayload(app: AppItem): AppSettingsPayload {
  const origin = `https://${app.slug}.disposabl.xyz`
  return {
    app: {
      _id: app._id,
      name: app.name,
      slug: app.slug,
      packageName: app.packageName ?? `com.disposabl.${app.slug.replace(/[^a-z0-9]/gi, '')}`,
      githubOwner: app.githubOwner ?? '',
      githubRepoName: app.githubRepoName ?? app.slug,
      platforms: app.platforms,
      hasAuthentication: true,
      oauthOrigin: origin,
      usesConvexSiteCallback: false,
    },
    callbacks: {
      appleDomain: `${app.slug}.disposabl.xyz`,
      appleReturnUrl: `${origin}/oauth/apple/callback`,
      googleRedirectUri: `${origin}/oauth/google/callback`,
    },
    accountConnections: {
      apple: null,
      google: null,
      appleStore: false,
      playStore: false,
    },
    auth: {
      apple: {
        enabled: false,
        usesAccountDefault: false,
        ready: false,
        missingReason: 'Connect Sign in with Apple in Account Connections first.',
      },
      google: {
        enabled: false,
        mode: 'account',
        hasSecret: false,
        ready: false,
        missingReason:
          'Connect Google OAuth in Account Connections or switch to an app-specific client.',
      },
    },
    secrets: [],
  }
}
