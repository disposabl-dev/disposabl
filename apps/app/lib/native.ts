import { One } from 'one'

export const hapticSelection = () => One.Haptics.selection()
export const hapticImpact = (style: 'light' | 'medium' | 'heavy' = 'medium') =>
  One.Haptics.impact(style)
export const hapticNotification = (type: 'success' | 'warning' | 'error' = 'success') =>
  One.Haptics.notification(type)

export const openExternalUrl = (url: string) => One.Linking.open(url)

export async function copyText(text: string): Promise<boolean> {
  return One.Clipboard.setString(text)
}

export const readStorage = (key: string) => One.Storage.getItem(key)
export const writeStorage = (key: string, value: string) => One.Storage.setItem(key, value)

export const pickDocuments = (opts: { type: string[]; multiple?: boolean }) =>
  One.DocumentPicker.getDocument(opts)

export function fileToPreviewUri(file: unknown): string {
  const f = file as { uri?: string } | null
  return typeof f?.uri === 'string' ? f.uri : ''
}

export function revokePreviewUri(_uri: string): void {}
