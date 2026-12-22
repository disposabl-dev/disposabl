import type { TabId } from './types'
import type { InstallQueryTarget } from './urlSync'

const VALID_TABS = new Set<TabId>(['chat', 'apps', 'guides'])
const DRAFT_KEY = 'disposabl.pending_prompt.v1'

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
  installTarget: InstallQueryTarget | null
  publishView: boolean
} {
  if (typeof window === 'undefined') {
    return {
      tab: 'chat',
      hasExplicitTab: false,
      appSlug: null,
      installTarget: null,
      publishView: false,
    }
  }
  try {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
    const publishMatch = /^\/apps\/([^/]+)\/publish$/i.exec(pathname)
    if (publishMatch?.[1]) {
      return {
        tab: 'apps',
        hasExplicitTab: true,
        appSlug: decodeURIComponent(publishMatch[1]),
        installTarget: null,
        publishView: true,
      }
    }
    const params = new URLSearchParams(window.location.search)
    const rawTab = params.get('tab') as TabId | null
    const hasExplicitTab = Boolean(rawTab && VALID_TABS.has(rawTab))
    const tab = hasExplicitTab ? (rawTab as TabId) : 'chat'
    const appSlug = params.get('app') || null
    const rawInstall = params.get('install')
    const installTarget: InstallQueryTarget | null =
      rawInstall === 'ios' || rawInstall === 'android' ? rawInstall : null
    const publishView = params.get('view') === 'publish' && Boolean(appSlug)
    return { tab, hasExplicitTab, appSlug, installTarget, publishView }
  } catch {
    return {
      tab: 'chat',
      hasExplicitTab: false,
      appSlug: null,
      installTarget: null,
      publishView: false,
    }
  }
}

export function syncRouteUrl(tab: TabId, appSlug: string | null, publishView = false) {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    if (publishView && appSlug) {
      const target = `/apps/${encodeURIComponent(appSlug)}/publish`
      if (url.pathname !== target || url.search) {
        window.history.pushState(null, '', target)
      }
      return
    }
    if (url.pathname !== '/' && !/^\/apps\/[^/]+\/publish$/i.test(url.pathname)) return
    const next = new URL('/', url.origin)
    if (tab !== 'chat' || appSlug) {
      next.searchParams.set('tab', tab)
      if (appSlug) next.searchParams.set('app', appSlug)
    }
    window.history.replaceState(null, '', next.pathname + next.search + next.hash)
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
