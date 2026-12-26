import type { TabId } from './types'

export type InstallQueryTarget = 'ios' | 'android'
export type AppSection = 'details' | 'settings' | 'publish'

export function appShareUrl(appId: string): string {
  return `https://www.disposabl.dev/apps/${encodeURIComponent(appId)}`
}

export function extractAppIdFromPath(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, '') || '/'
  const match = /^\/apps\/([^/]+)(?:\/(?:publish|settings))?$/i.exec(clean)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function isEmbeddedFrame(): boolean {
  return false
}

export function readInitialRoute(): {
  tab: TabId
  hasExplicitTab: boolean
  appSlug: string | null
  appSection: AppSection
  installTarget: InstallQueryTarget | null
  publishView: boolean
  demoRequested: boolean
} {
  return {
    tab: 'chat',
    hasExplicitTab: false,
    appSlug: null,
    appSection: 'details',
    installTarget: null,
    publishView: false,
    demoRequested: false,
  }
}

export function syncRouteUrl(
  _tab: TabId,
  _appSlug: string | null,
  _section: AppSection | boolean = 'details',
) {
  // No-op on native platforms.
}

export function subscribeRoutePop(
  _handler: (route: ReturnType<typeof readInitialRoute>) => void,
): () => void {
  return () => {}
}

export function loadDraftPrompt(): string {
  return ''
}

export function saveDraftPrompt(_text: string) {
  // Handled in memory on native.
}
