import { One } from 'one'

export const hapticSelection = () => {
  try {
    One.Haptics.selection()
  } catch {
    return
  }
}
export const hapticImpact = (style: 'light' | 'medium' | 'heavy' = 'medium') => {
  try {
    One.Haptics.impact(style)
  } catch {
    return
  }
}
export const hapticNotification = (type: 'success' | 'warning' | 'error' = 'success') => {
  try {
    One.Haptics.notification(type)
  } catch {
    return
  }
}

export const openExternalUrl = (url: string) => One.Linking.open(url)

export async function copyText(text: string): Promise<boolean> {
  return One.Clipboard.setString(text)
}

export const readStorage = (key: string) => {
  try {
    return One.Storage.getItem(key)
  } catch {
    return null
  }
}
export const writeStorage = (key: string, value: string) => {
  try {
    One.Storage.setItem(key, value)
  } catch {
    return
  }
}

export const pickDocuments = (opts: { type: string[]; multiple?: boolean }) =>
  One.DocumentPicker.getDocument(opts)

export function fileToPreviewUri(file: unknown): string {
  const f = file as { uri?: string } | null
  return typeof f?.uri === 'string' ? f.uri : ''
}

export function revokePreviewUri(_uri: string): void {}
