import { pickDocuments } from './native'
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

export function inferAttachmentKind(mime?: string, name?: string): 'image' | 'video' | 'file' {
  const m = (mime ?? '').toLowerCase()
  const n = (name ?? '').toLowerCase()
  if (m.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|heic)$/.test(n)) return 'image'
  if (m.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/.test(n)) return 'video'
  return 'file'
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
  const next: PendingAttachment[] = []
  for (const asset of picked.assets) {
    if (currentCount + next.length >= max) break
    const filename = asset.name || 'Attachment'
    const mediaType = asset.mimeType || 'application/octet-stream'
    next.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      filename,
      mediaType,
      uri: asset.uri,
      kind: inferAttachmentKind(mediaType, filename),
    })
  }
  return next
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
        return {
          fileId: item.id,
          filename: item.filename,
          previewUrl: item.uri,
          kind: item.kind,
        }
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
