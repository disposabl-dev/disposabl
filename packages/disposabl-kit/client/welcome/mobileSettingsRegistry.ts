export type MobileSettingsExtraItem = {
  label: string
  summary?: string
  onOpen: () => void
}

let currentItem: MobileSettingsExtraItem | null = null
const listeners = new Set<() => void>()

export function registerMobileSettingsItem(item: MobileSettingsExtraItem): () => void {
  currentItem = item
  for (const listener of listeners) listener()
  return () => {
    if (currentItem === item) {
      currentItem = null
      for (const listener of listeners) listener()
    }
  }
}

export function getMobileSettingsItem(): MobileSettingsExtraItem | null {
  return currentItem
}

export function subscribeMobileSettingsItem(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
