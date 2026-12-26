import type { TabId } from './types'
import type { AppSection, InstallQueryTarget } from './urlSync'

const VALID_TABS = new Set<TabId>(['chat', 'apps', 'guides'])
const DRAFT_KEY = 'disposabl.pending_prompt.v1'

export function appShareUrl(appId: string): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://www.disposabl.dev'
  return `${origin}/apps/${encodeURIComponent(appId)}`
}

export function extractAppIdFromPath(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, '') || '/'
  const match = /^\/apps\/([^/]+)(?:\/settings)?$/i.exec(clean)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.top !== window.self
  } catch {
    return true
  }
}

export function readInitialRoute(): {
  tab: TabId
  hasExplicitTab: boolean
  appSlug: string | null
  appSection: AppSection
  installTarget: InstallQueryTarget | null
  demoRequested: boolean
} {
  if (typeof window === 'undefined') {
    return {
      tab: 'chat',
      hasExplicitTab: false,
      appSlug: null,
      appSection: 'details',
      installTarget: null,
      demoRequested: false,
    }
  }
  try {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
    const params = new URLSearchParams(window.location.search)
    const demoRequested = params.get('demo') === '1' || params.get('demo') === 'true'

    const settingsMatch = /^\/apps\/([^/]+)\/settings$/i.exec(pathname)
    if (settingsMatch?.[1]) {
      return {
        tab: 'apps',
        hasExplicitTab: true,
        appSlug: decodeURIComponent(settingsMatch[1]),
        appSection: 'settings',
        installTarget: null,
        demoRequested,
      }
    }

    const detailMatch = /^\/apps\/([^/]+)$/i.exec(pathname)
    if (detailMatch?.[1]) {
      return {
        tab: 'apps',
        hasExplicitTab: true,
        appSlug: decodeURIComponent(detailMatch[1]),
        appSection: 'details',
        installTarget: null,
        demoRequested,
      }
    }

    const rawTab = params.get('tab') as TabId | null
    const hasExplicitTab = Boolean(rawTab && VALID_TABS.has(rawTab))
    const tab = hasExplicitTab ? (rawTab as TabId) : pathname === '/apps' ? 'apps' : 'chat'
    const appSlug = params.get('app') || null
    const rawInstall = params.get('install')
    const installTarget: InstallQueryTarget | null =
      rawInstall === 'ios' || rawInstall === 'android' ? rawInstall : null
    const rawView = params.get('view')
    const appSection: AppSection = appSlug && rawView === 'settings' ? 'settings' : 'details'
    return {
      tab,
      hasExplicitTab: hasExplicitTab || pathname === '/apps',
      appSlug,
      appSection,
      installTarget,
      demoRequested,
    }
  } catch {
    return {
      tab: 'chat',
      hasExplicitTab: false,
      appSlug: null,
      appSection: 'details',
      installTarget: null,
      demoRequested: false,
    }
  }
}

export function syncRouteUrl(tab: TabId, appSlug: string | null, section: AppSection = 'details') {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    const preserveDemo = url.searchParams.get('demo') === '1'

    if (tab === 'apps' && appSlug) {
      const encoded = encodeURIComponent(appSlug)
      const targetPath = section === 'settings' ? `/apps/${encoded}/settings` : `/apps/${encoded}`
      const next = new URL(targetPath, url.origin)
      if (preserveDemo) next.searchParams.set('demo', '1')
      const targetHref = next.pathname + next.search
      if (url.pathname + url.search !== targetHref) {
        window.history.pushState(null, '', targetHref)
      }
      return
    }

    const isManagedPath =
      url.pathname === '/' ||
      url.pathname === '/apps' ||
      url.pathname === '/guides' ||
      /^\/apps\/[^/]+(?:\/settings)?$/i.test(url.pathname)
    if (!isManagedPath) return

    const nextPath = tab === 'apps' ? '/apps' : tab === 'guides' ? '/guides' : '/'
    const next = new URL(nextPath, url.origin)
    if (preserveDemo) next.searchParams.set('demo', '1')
    const targetHref = next.pathname + next.search + url.hash
    if (url.pathname + url.search + url.hash !== targetHref) {
      window.history.replaceState(null, '', targetHref)
    }
  } catch {
    // Ignore history API errors in sandboxed iframes.
  }
}

export function subscribeRoutePop(
  handler: (route: ReturnType<typeof readInitialRoute>) => void,
): () => void {
  if (typeof window === 'undefined') return () => {}
  const listener = () => handler(readInitialRoute())
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}

export function loadDraftPrompt(): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.sessionStorage.getItem(DRAFT_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveDraftPrompt(text: string) {
  if (typeof window === 'undefined') return
  try {
    if (text.trim()) window.sessionStorage.setItem(DRAFT_KEY, text)
    else window.sessionStorage.removeItem(DRAFT_KEY)
  } catch {
    // Ignore private browsing quota errors.
  }
}
