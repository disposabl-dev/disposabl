import { fileToPreviewUri, pickDocuments } from './native'
import type { SendAttachmentInput } from './workspaceData'

export type PendingAttachment = {
  id: string
  filename: string
  mediaType: string
  uri: string
  kind: 'image' | 'video' | 'file'
}

export type UploadUrlGenerator = (contentType?: string) => Promise<{
  fileId: string
  url: string
  method: 'PUT' | 'POST'
  contentType: string
} | null>

export function inferAttachmentKind(mime = '', name = ''): 'image' | 'video' | 'file' {
  const m = mime.toLowerCase()
  const n = name.toLowerCase()
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|heic)$/.test(n)) return 'image'
  if (m.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/.test(n)) return 'video'
  return 'file'
}

const makePending = (filename: string, mediaType: string, uri: string): PendingAttachment => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  filename,
  mediaType,
  uri,
  kind: inferAttachmentKind(mediaType, filename),
})

export function filesToPendingAttachments(
  files: ArrayLike<unknown> | null | undefined,
  currentCount: number,
  max = 5,
  fallbackName?: (mediaType: string) => string,
): PendingAttachment[] {
  if (!files?.length || currentCount >= max) return []
  const next: PendingAttachment[] = []
  for (let i = 0; i < files.length && currentCount + next.length < max; i++) {
    const file = files[i]
    const meta = file as { name?: string; type?: string } | null
    const mediaType = meta?.type || 'application/octet-stream'
    const uri = fileToPreviewUri(file)
    if (!uri) continue
    const filename = meta?.name || fallbackName?.(mediaType) || 'Attachment'
    next.push(makePending(filename, mediaType, uri))
  }
  return next
}

export async function pickPendingAttachments(
  currentCount: number,
  max = 5,
): Promise<PendingAttachment[]> {
  if (currentCount >= max) return []
  const picked = await pickDocuments({
    type: ['image/*', 'application/pdf', 'text/*', 'audio/*'],
    multiple: true,
  })
  if (!picked || picked.canceled || !picked.assets?.length) return []
  return picked.assets
    .slice(0, Math.max(0, max - currentCount))
    .map((a) =>
      makePending(a.name || 'Attachment', a.mimeType || 'application/octet-stream', a.uri),
    )
}

export async function uploadPendingAttachments(
  items: PendingAttachment[],
  generateUploadUrl: UploadUrlGenerator,
): Promise<SendAttachmentInput[]> {
  if (!items.length) return []
  return Promise.all(
    items.map(async (item) => {
      const target = await generateUploadUrl(item.mediaType)
      if (!target) {
        return { fileId: item.id, filename: item.filename, previewUrl: item.uri, kind: item.kind }
      }
      const blob = await fetch(item.uri).then((r) => r.blob())
      const res = await fetch(target.url, {
        method: target.method,
        headers: { 'Content-Type': target.contentType },
        body: blob,
      })
      if (!res.ok) throw new Error('Upload failed')
      const storageId =
        target.method === 'POST'
          ? ((await res.json()) as { storageId?: string }).storageId
          : undefined
      return {
        fileId: target.fileId,
        storageId,
        filename: item.filename,
        previewUrl: item.uri,
        kind: item.kind,
      }
    }),
  )
}
