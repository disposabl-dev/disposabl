import codebaseScout from '@disposabl/legacy-ui/client/welcome/codebase-scout.jpg'
import inboxZero from '@disposabl/legacy-ui/client/welcome/inbox-zero.jpg'
import neonDrift from '@disposabl/legacy-ui/client/welcome/neon-drift.jpg'
import pulseStudio from '@disposabl/legacy-ui/client/welcome/pulse-studio.jpg'
import snowglobe3d from '@disposabl/legacy-ui/client/welcome/snowglobe-3d.jpg'

export const SHOWCASE_IMAGES = {
  snowglobe3d,
  neonDrift,
  inboxZero,
  pulseStudio,
  codebaseScout,
} as const

const POOL = [snowglobe3d, neonDrift, pulseStudio, inboxZero, codebaseScout] as const

export function artworkForSlug(slug: string): string {
  const key = slug.toLowerCase()
  if (key.includes('snow') || key.includes('globe') || key.includes('santa')) return snowglobe3d
  if (key.includes('neon') || key.includes('drift') || key.includes('game')) return neonDrift
  if (key.includes('inbox') || key.includes('mail') || key.includes('zero')) return inboxZero
  if (key.includes('pulse') || key.includes('studio') || key.includes('audio')) return pulseStudio
  if (key.includes('scout') || key.includes('code')) return codebaseScout
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return POOL[hash % POOL.length]!
}
