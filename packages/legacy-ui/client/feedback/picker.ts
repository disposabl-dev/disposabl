import { One } from 'one'

export type PickedFile = { id: string; name: string; type: string; read: () => Promise<ArrayBuffer> }

const mime: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', json: 'application/json', pdf: 'application/pdf', txt: 'text/plain', log: 'text/plain',
}

export async function pickFiles(): Promise<PickedFile[]> {
  const res = await One.DocumentPicker.getDocument({ multiple: true })
  if (res.canceled) return []
  return res.assets.map((a) => ({
    id: a.uri,
    name: a.name,
    type: a.mimeType?.split(';', 1)[0]!.trim().toLowerCase() || mime[a.name.toLowerCase().split('.').pop() ?? ''] || 'application/octet-stream',
    read: () => new One.FileSystem.File(a.uri).arrayBuffer(),
  }))
}
