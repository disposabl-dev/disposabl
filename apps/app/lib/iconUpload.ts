import { pickDocuments } from './native'

export type PickedLogo = {
  uri: string
  filename: string
  mediaType: string
}

export async function renderSvgToIconBlob(
  svg: string,
): Promise<{ blob: Blob; contentType: string; filename: string }> {
  return {
    blob: new Blob([svg], { type: 'image/svg+xml' }),
    contentType: 'image/svg+xml',
    filename: 'app-icon.svg',
  }
}

export async function pickLogoFile(): Promise<PickedLogo | null> {
  const picked = await pickDocuments({
    type: ['image/*'],
    multiple: false,
  })
  const asset = picked && !picked.canceled ? picked.assets?.[0] : undefined
  if (!asset?.uri) return null
  return {
    uri: asset.uri,
    filename: asset.name || 'app-icon.png',
    mediaType: asset.mimeType || 'image/png',
  }
}
