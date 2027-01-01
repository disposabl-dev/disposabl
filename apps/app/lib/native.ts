import { One } from 'one'

const safe = (fn: () => void) => {
  try {
    fn()
  } catch {}
}

export const hapticSelection = () => safe(() => One.Haptics.selection())
export const hapticImpact = (style: 'light' | 'medium' | 'heavy' = 'medium') =>
  safe(() => One.Haptics.impact(style))
export const hapticNotification = (type: 'success' | 'warning' | 'error' = 'success') =>
  safe(() => One.Haptics.notification(type))

export const openExternalUrl = (url: string) => One.Linking.open(url)
export const navigateCheckoutUrl = (url: string) => One.Linking.open(url)
export const copyText = (text: string): Promise<boolean> => One.Clipboard.setString(text)

export function readStorage(key: string): string | null {
  try {
    return One.Storage.getItem(key)
  } catch {
    return null
  }
}

export const writeStorage = (key: string, value: string) =>
  safe(() => One.Storage.setItem(key, value))

export const pickDocuments = (opts: { type: string[]; multiple?: boolean }) =>
  One.DocumentPicker.getDocument(opts)

export function fileToPreviewUri(file: unknown): string {
  const uri = (file as { uri?: unknown } | null)?.uri
  return typeof uri === 'string' ? uri : ''
}

export const revokePreviewUri = (_uri: string): void => {}
