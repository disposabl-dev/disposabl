import codebaseScout from '@disposabl/kit/client/welcome/codebase-scout.jpg'
import inboxZero from '@disposabl/kit/client/welcome/inbox-zero.jpg'
import neonDrift from '@disposabl/kit/client/welcome/neon-drift.jpg'
import pocketChef from '@disposabl/kit/client/welcome/pocket-chef.jpg'
import pulseStudio from '@disposabl/kit/client/welcome/pulse-studio.jpg'

export const SHOWCASE_IMAGES = {
  pocketChef,
  neonDrift,
  inboxZero,
  pulseStudio,
  codebaseScout,
} as const

const POOL = [pocketChef, neonDrift, pulseStudio, inboxZero, codebaseScout] as const

export function artworkForSlug(slug: string): string {
  const key = slug.toLowerCase()
  if (key.includes('chef') || key.includes('meal') || key.includes('food')) return pocketChef
  if (key.includes('neon') || key.includes('drift') || key.includes('game')) return neonDrift
  if (key.includes('inbox') || key.includes('mail') || key.includes('zero')) return inboxZero
  if (key.includes('pulse') || key.includes('studio') || key.includes('audio')) return pulseStudio
  if (key.includes('scout') || key.includes('code')) return codebaseScout
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return POOL[hash % POOL.length]!
}
