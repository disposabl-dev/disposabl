import type { TabId } from './types'
import type { AppSection, InitialRoute, InstallQueryTarget } from './urlSync'

const VALID_TABS = new Set<TabId>(['chat', 'apps', 'guides'])
const DRAFT_KEY = 'disposabl.pending_prompt.v1'
const DEFAULT_ROUTE: InitialRoute = {
  tab: 'chat',
  hasExplicitTab: false,
  appSlug: null,
  appSection: 'details',
  installTarget: null,
  demoRequested: false,
}

export function appShareUrl(appId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://www.disposabl.dev'
  return `${origin}/apps/${encodeURIComponent(appId)}`
}

export function appStorePreviewUrl(appId: string, store: 'apple' | 'play'): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://www.disposabl.dev'
  return `${origin}/apps/${encodeURIComponent(appId)}/stores/${store === 'apple' ? 'app-store' : 'play-store'}`
}

export function publishingDocsUrl(): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://www.disposabl.dev'
  return `${origin}/docs/publishing`
}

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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

function hasCanvasLiveHash(hash: string): boolean {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw) return false
  if (raw === '__canvas_live') return true
  const params = new URLSearchParams(raw)
  if (!params.has('__canvas_live')) return false
  const val = params.get('__canvas_live')
  return val === '' || val === '1' || val === 'true'
}

export function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false
  let embedded = false
  try {
    embedded = window.top !== window.self
  } catch {
    embedded = true
  }
  if (!embedded) return false
  // Allow live Convex ONLY inside loopback dev Disposabl Canvas iframes tagged with #__canvas_live.
  // Production builds and sandboxed MCP iframes (origin === "null") stay strictly blocked.
  if (process.env.NODE_ENV !== 'development') return true
  try {
    // Reject opaque/sandboxed frames (e.g. sandbox="allow-scripts" without allow-same-origin)
    // where window.origin is "null" even if window.location.origin is loopback.
    if (typeof window.origin === 'string' && (!window.origin || window.origin === 'null')) {
      return true
    }
    const loc = window.location
    if (!loc || !loc.origin || loc.origin === 'null') return true
    if (typeof window.origin === 'string' && window.origin !== loc.origin) return true
    if (loc.protocol !== 'http:' && loc.protocol !== 'https:') return true
    if (!LOOPBACK_HOSTS.has(loc.hostname.toLowerCase())) return true
    if (hasCanvasLiveHash(loc.hash || '')) return false
  } catch {
    return true
  }
  return true
}

export function readInitialRoute(): InitialRoute {
  if (typeof window === 'undefined') return { ...DEFAULT_ROUTE }
  try {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
    const params = new URLSearchParams(window.location.search)
    const demoRequested = params.get('demo') === '1' || params.get('demo') === 'true'
    const appMatch = /^\/apps\/([^/]+)(\/settings|\/stores\/(app-store|play-store))?$/i.exec(
      pathname,
    )
    if (appMatch?.[1]) {
      const sub = appMatch[2]?.toLowerCase()
      const section: AppSection =
        sub === '/settings'
          ? 'settings'
          : sub === '/stores/app-store'
            ? 'app-store'
            : sub === '/stores/play-store'
              ? 'play-store'
              : 'details'
      return {
        tab: 'apps',
        hasExplicitTab: true,
        appSlug: decodeURIComponent(appMatch[1]),
        appSection: section,
        installTarget: null,
        demoRequested,
      }
    }
    const rawTab = params.get('tab') as TabId | null
    const hasExplicitTab = Boolean(rawTab && VALID_TABS.has(rawTab))
    const appSlug = params.get('app') || null
    const rawInstall = params.get('install')
    return {
      tab: hasExplicitTab ? rawTab! : pathname === '/apps' ? 'apps' : 'chat',
      hasExplicitTab: hasExplicitTab || pathname === '/apps',
      appSlug,
      appSection: appSlug && params.get('view') === 'settings' ? 'settings' : 'details',
      installTarget:
        rawInstall === 'ios' || rawInstall === 'android'
          ? (rawInstall as InstallQueryTarget)
          : null,
      demoRequested,
    }
  } catch {
    return { ...DEFAULT_ROUTE }
  }
}

export function syncRouteUrl(tab: TabId, appSlug: string | null, section: AppSection = 'details') {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    const preserveDemo =
      url.searchParams.get('demo') === '1' || url.searchParams.get('demo') === 'true'
    if (tab === 'apps' && appSlug) {
      const suffix =
        section === 'settings'
          ? '/settings'
          : section === 'app-store'
            ? '/stores/app-store'
            : section === 'play-store'
              ? '/stores/play-store'
              : ''
      const next = new URL(`/apps/${encodeURIComponent(appSlug)}${suffix}`, url.origin)
      if (preserveDemo) next.searchParams.set('demo', '1')
      const preservedHash = hasCanvasLiveHash(url.hash) ? url.hash : ''
      const href = next.pathname + next.search + preservedHash
      if (url.pathname + url.search + (preservedHash ? url.hash : '') !== href)
        window.history.pushState(null, '', href)
      return
    }
    if (
      !/^\/(?:$|apps(?:\/[^/]+(?:\/settings|\/stores\/(?:app-store|play-store))?)?$|guides$)/i.test(
        url.pathname,
      )
    )
      return
    const next = new URL(tab === 'chat' ? '/' : `/${tab}`, url.origin)
    if (preserveDemo) next.searchParams.set('demo', '1')
    const href = next.pathname + next.search + url.hash
    if (url.pathname + url.search + url.hash !== href) window.history.replaceState(null, '', href)
  } catch {}
}

export function subscribeRoutePop(handler: (route: InitialRoute) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = () => handler(readInitialRoute())
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

export function loadDraftPrompt(): string {
  try {
    return typeof window !== 'undefined' ? (window.sessionStorage.getItem(DRAFT_KEY) ?? '') : ''
  } catch {
    return ''
  }
}

export function saveDraftPrompt(text: string) {
  try {
    if (typeof window === 'undefined') return
    if (text.trim()) window.sessionStorage.setItem(DRAFT_KEY, text)
    else window.sessionStorage.removeItem(DRAFT_KEY)
  } catch {}
}
