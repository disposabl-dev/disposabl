export function subscribeActive(_cb: () => void) {
  return undefined
}

export async function openExternalUrl(url: string) {
  if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
}
