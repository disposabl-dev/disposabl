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
} {
  if (typeof window === 'undefined') {
    return { tab: 'chat', hasExplicitTab: false, appSlug: null, installTarget: null }
  }
  try {
    const params = new URLSearchParams(window.location.search)
    const rawTab = params.get('tab') as TabId | null
    const hasExplicitTab = Boolean(rawTab && VALID_TABS.has(rawTab))
    const tab = hasExplicitTab ? (rawTab as TabId) : 'chat'
    const appSlug = params.get('app') || null
    const rawInstall = params.get('install')
    const installTarget: InstallQueryTarget | null =
      rawInstall === 'ios' || rawInstall === 'android' ? rawInstall : null
    return { tab, hasExplicitTab, appSlug, installTarget }
  } catch {
    return { tab: 'chat', hasExplicitTab: false, appSlug: null, installTarget: null }
  }
}

export function syncRouteUrl(tab: TabId, appSlug: string | null) {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    if (url.pathname !== '/') return
    url.searchParams.delete('install')
    if (tab === 'chat' && !appSlug) {
      url.searchParams.delete('tab')
      url.searchParams.delete('app')
    } else {
      url.searchParams.set('tab', tab)
      if (appSlug) url.searchParams.set('app', appSlug)
      else url.searchParams.delete('app')
    }
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  } catch {
    // Ignore history API errors in sandboxed iframes.
  }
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
