import type { TabId } from './types'

const VALID_TABS = new Set<TabId>(['home', 'chat', 'apps', 'guides'])
const DRAFT_KEY = 'disposabl.pending_prompt.v1'

export function isEmbeddedFrame(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.top !== window.self
  } catch {
    return true
  }
}

export function readInitialRoute(): { tab: TabId; appSlug: string | null } {
  if (typeof window === 'undefined') return { tab: 'home', appSlug: null }
  try {
    const params = new URLSearchParams(window.location.search)
    const rawTab = params.get('tab') as TabId | null
    const tab = rawTab && VALID_TABS.has(rawTab) ? rawTab : 'home'
    const appSlug = params.get('app') || null
    return { tab, appSlug }
  } catch {
    return { tab: 'home', appSlug: null }
  }
}

export function syncRouteUrl(tab: TabId, appSlug: string | null) {
  if (typeof window === 'undefined') return
  try {
    const url = new URL(window.location.href)
    if (url.pathname !== '/') return
    if (tab === 'home' && !appSlug) {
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
