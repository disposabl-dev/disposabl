export type PickedFile = { id: string; name: string; type: string; read: () => Promise<ArrayBuffer> }

export function pickFiles(): Promise<PickedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    const done = (files: FileList | null) =>
      resolve(Array.from(files ?? []).map((f) => ({ id: `${f.name}:${f.size}:${f.lastModified}`, name: f.name, type: f.type || 'application/octet-stream', read: () => f.arrayBuffer() })))
    input.addEventListener('change', () => done(input.files), { once: true })
    input.addEventListener('cancel', () => done(null), { once: true })
    input.click()
  })
}
