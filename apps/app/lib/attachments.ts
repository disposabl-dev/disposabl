/**
 * Attachment type validation, shared by the composer.
 *
 * Only file types the model/gateway accepts as attachments are
 * supported (images, PDF, plain text). Anything else — video like
 * .mp4, audio, archives — uploads fine but fails the generation
 * downstream, so it is rejected at pick/submit time instead of being
 * uploaded. Mirrors the backend check in convex/files.ts. SVG is
 * excluded (not a supported image input).
 *
 * Ported verbatim from sandboxer (vivek-yast/sandboxer src/lib/attachments.ts).
 * Pure module with no JSX/DOM imports, so tests can import it directly
 *.
 */
export const SUPPORTED_ATTACHMENT_TYPES = [
  'image/*',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
] as const

export const SUPPORTED_ATTACHMENT_ACCEPT = SUPPORTED_ATTACHMENT_TYPES.join(',')

const SUPPORTED_ATTACHMENT_TYPE_SET = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
])

const SUPPORTED_ATTACHMENT_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'avif',
  'heic',
  'heif',
  'bmp',
  'tif',
  'tiff',
  'pdf',
  'txt',
  'md',
  'markdown',
  'csv',
  'json',
])

export const UNSUPPORTED_ATTACHMENT_MESSAGE =
  'Unsupported file type. Supported types: images, PDF, text, Markdown, CSV, and JSON.'

export function isSupportedAttachment(
  mediaType: string | undefined,
  filename: string | undefined,
): boolean {
  const type = (mediaType ?? '').toLowerCase()
  if (type.startsWith('image/')) return type !== 'image/svg+xml'
  if (SUPPORTED_ATTACHMENT_TYPE_SET.has(type)) return true
  if (type && type !== 'application/octet-stream') return false
  // Unknown/generic MIME (some OSes report none for .txt/.md/.csv):
  // fall back to the filename extension.
  const ext = filename?.toLowerCase().split('.').pop()
  return ext !== undefined && SUPPORTED_ATTACHMENT_EXTENSIONS.has(ext)
}

/** Attachment limits — mirror the backend (convex/files.ts, convex/threads). */
export const MAX_ATTACHMENTS = 10
export const MAX_ATTACHMENT_SIZE_BYTES = 20 * 1024 * 1024

export type PendingAttachment = {
  id: string
  filename: string
  mediaType?: string
  uri: string
  size?: number
}
