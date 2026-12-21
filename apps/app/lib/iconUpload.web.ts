import { svgToDataUrl } from './appIcon'

export type PickedLogo = {
  uri: string
  filename: string
  mediaType: string
}

/**
 * Rasterizes an SVG app icon into a crisp 512×512 PNG on web so the uploaded logo
 * renders natively across Web, iOS, Android, and macOS. Falls back to SVG if canvas is unavailable.
 */
export async function renderSvgToIconBlob(
  svg: string,
): Promise<{ blob: Blob; contentType: string; filename: string }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return {
      blob: new Blob([svg], { type: 'image/svg+xml' }),
      contentType: 'image/svg+xml',
      filename: 'app-icon.svg',
    }
  }
  try {
    const size = 512
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d context unavailable')
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      const timer = setTimeout(() => reject(new Error('SVG load timeout')), 1500)
      el.onload = () => {
        clearTimeout(timer)
        resolve(el)
      }
      el.onerror = () => {
        clearTimeout(timer)
        reject(new Error('SVG load failed'))
      }
      el.src = svgToDataUrl(svg)
    })
    ctx.drawImage(img, 0, 0, size, size)
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500)
      canvas.toBlob((b) => {
        clearTimeout(timer)
        resolve(b)
      }, 'image/png')
    })
    if (pngBlob && pngBlob.size > 0) {
      return { blob: pngBlob, contentType: 'image/png', filename: 'app-icon.png' }
    }
  } catch {
    // Fall back to SVG blob cleanly in restricted/headless environments.
  }
  return {
    blob: new Blob([svg], { type: 'image/svg+xml' }),
    contentType: 'image/svg+xml',
    filename: 'app-icon.svg',
  }
}

export async function pickLogoFile(): Promise<PickedLogo | null> {
  return null
}
