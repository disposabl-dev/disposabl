import type { TabId } from './types'

export type InstallQueryTarget = 'ios' | 'android'

export function isEmbeddedFrame(): boolean {
  return false
}

export function readInitialRoute(): {
  tab: TabId
  hasExplicitTab: boolean
  appSlug: string | null
  installTarget: InstallQueryTarget | null
  publishView: boolean
} {
  return {
    tab: 'chat',
    hasExplicitTab: false,
    appSlug: null,
    installTarget: null,
    publishView: false,
  }
}

export function syncRouteUrl(_tab: TabId, _appSlug: string | null, _publishView = false) {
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
