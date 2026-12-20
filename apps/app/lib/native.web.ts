export const hapticSelection = () => {}
export const hapticImpact = (_style?: 'light' | 'medium' | 'heavy') => {}
export const hapticNotification = (_type?: 'success' | 'warning' | 'error') => {}

export async function openExternalUrl(url: string): Promise<void> {
  if (typeof window === 'undefined') return
  window.open(url, '_blank', 'noopener,noreferrer')
}

export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return false
  await navigator.clipboard.writeText(text)
  return true
}

export function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

export function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

export function pickDocuments(opts: { type: string[]; multiple?: boolean }): Promise<{
  canceled: boolean
  assets?: Array<{ name?: string; mimeType?: string; uri: string }>
}> {
  if (typeof document === 'undefined') return Promise.resolve({ canceled: true })
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = opts.type.join(',')
    input.multiple = Boolean(opts.multiple)
    let settled = false
    const finish = (result: {
      canceled: boolean
      assets?: Array<{ name?: string; mimeType?: string; uri: string }>
    }) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    input.onchange = () => {
      const files = Array.from(input.files ?? [])
      finish(
        files.length
          ? {
              canceled: false,
              assets: files.map((file) => ({
                name: file.name,
                mimeType: file.type || 'application/octet-stream',
                uri: URL.createObjectURL(file),
              })),
            }
          : { canceled: true },
      )
    }
    input.oncancel = () => finish({ canceled: true })
    input.click()
  })
}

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
