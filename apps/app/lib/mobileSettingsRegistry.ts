export type MobileSettingsExtraItem = { label: string; summary?: string; onOpen: () => void }

let currentItem: MobileSettingsExtraItem | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((fn) => fn())

export function registerMobileSettingsItem(item: MobileSettingsExtraItem): () => void {
  currentItem = item
  notify()
  return () => {
    if (currentItem !== item) return
    currentItem = null
    notify()
  }
}

export const getMobileSettingsItem = () => currentItem

export function subscribeMobileSettingsItem(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
