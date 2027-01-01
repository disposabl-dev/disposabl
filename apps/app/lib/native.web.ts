import { One } from 'one'

export const hapticSelection = () => {}
export const hapticImpact = (_style?: 'light' | 'medium' | 'heavy') => {}
export const hapticNotification = (_type?: 'success' | 'warning' | 'error') => {}

export async function openExternalUrl(url: string): Promise<void> {
  if (typeof window !== 'undefined') await One.Linking.open(url)
}

export async function navigateCheckoutUrl(url: string): Promise<void> {
  if (typeof window === 'undefined') return
  const parsed = new URL(url, window.location.origin)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return
  window.location.assign(parsed.toString())
}

export const copyText = (text: string): Promise<boolean> => One.Clipboard.setString(text)

export function readStorage(key: string): string | null {
  try {
    return One.Storage.getItem(key)
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    One.Storage.setItem(key, value)
  } catch {}
}

export const pickDocuments = (opts: { type: string[]; multiple?: boolean }) =>
  One.DocumentPicker.getDocument(opts)

export function fileToPreviewUri(file: unknown): string {
  const uri = (file as { uri?: unknown } | null)?.uri
  if (typeof uri === 'string' && uri) return uri
  if (typeof URL !== 'undefined' && typeof Blob !== 'undefined' && file instanceof Blob) {
    return URL.createObjectURL(file)
  }
  return ''
}

export function revokePreviewUri(uri: string): void {
  if (typeof URL !== 'undefined' && uri.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(uri)
    } catch {}
  }
}
