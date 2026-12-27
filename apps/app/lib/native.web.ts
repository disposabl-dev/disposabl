import { One } from 'one'

export const hapticSelection = () => {}
export const hapticImpact = (_style?: 'light' | 'medium' | 'heavy') => {}
export const hapticNotification = (_type?: 'success' | 'warning' | 'error') => {}

export async function openExternalUrl(url: string): Promise<void> {
  if (typeof window === 'undefined') return
  await One.Linking.open(url)
}

export async function copyText(text: string): Promise<boolean> {
  return One.Clipboard.setString(text)
}

export function readStorage(key: string): string | null {
  try {
    const value = One.Storage.getItem(key)
    if (value !== null) return value
    if (typeof localStorage !== 'undefined') {
      const legacy = localStorage.getItem(key)
      if (legacy !== null) {
        try {
          One.Storage.setItem(key, legacy)
          localStorage.removeItem(key)
        } catch {
          // Ignore storage quota/privacy migration errors.
        }
        return legacy
      }
    }
    return null
  } catch {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    } catch {
      return null
    }
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    One.Storage.setItem(key, value)
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
    }
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

export const pickDocuments = (opts: { type: string[]; multiple?: boolean }) =>
  One.DocumentPicker.getDocument(opts)

export function fileToPreviewUri(file: unknown): string {
  const f = file as { uri?: string } | null
  if (typeof f?.uri === 'string' && f.uri) return f.uri
  if (typeof URL !== 'undefined' && typeof Blob !== 'undefined' && file instanceof Blob) {
    return URL.createObjectURL(file)
  }
  return ''
}

export function revokePreviewUri(uri: string): void {
  if (typeof URL !== 'undefined' && uri.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(uri)
    } catch {
      // Ignore invalid blob URI revocation errors.
    }
  }
}
