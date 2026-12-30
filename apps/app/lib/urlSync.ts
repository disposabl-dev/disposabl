import type { TabId } from './types'

export type InstallQueryTarget = 'ios' | 'android'
export type AppSection = 'details' | 'settings' | 'app-store' | 'play-store'
export type InitialRoute = {
  tab: TabId
  hasExplicitTab: boolean
  appSlug: string | null
  appSection: AppSection
  installTarget: InstallQueryTarget | null
  demoRequested: boolean
}

const DEFAULT_ROUTE: InitialRoute = {
  tab: 'chat',
  hasExplicitTab: false,
  appSlug: null,
  appSection: 'details',
  installTarget: null,
  demoRequested: false,
}

export const appShareUrl = (appId: string) =>
  `https://www.disposabl.dev/apps/${encodeURIComponent(appId)}`

export const appStorePreviewUrl = (appId: string, store: 'apple' | 'play') =>
  `https://www.disposabl.dev/apps/${encodeURIComponent(appId)}/stores/${store === 'apple' ? 'app-store' : 'play-store'}`

export const publishingDocsUrl = () => 'https://www.disposabl.dev/docs/publishing'

export function extractAppIdFromPath(pathname: string): string | null {
  const m = /^\/apps\/([^/]+)(?:\/settings|\/stores\/(?:app-store|play-store))?$/i.exec(
    pathname.replace(/\/+$/, '') || '/',
  )
  if (!m?.[1]) return null
  try {
    return decodeURIComponent(m[1])
  } catch {
    return m[1]
  }
}

export const isEmbeddedFrame = () => false
export const readInitialRoute = (): InitialRoute => ({ ...DEFAULT_ROUTE })
export const syncRouteUrl = (
  _tab: TabId,
  _appSlug: string | null,
  _section: AppSection = 'details',
) => {}
export const subscribeRoutePop = (_handler: (route: InitialRoute) => void) => () => {}
export const loadDraftPrompt = () => ''
export const saveDraftPrompt = (_text: string) => {}
