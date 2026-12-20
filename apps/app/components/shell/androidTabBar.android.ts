import { Android } from 'one/android'

export function getAndroidTabBarColors(scheme: 'light' | 'dark'): {
  activeTint: string
  inactiveTint: string
  background: string
} {
  return {
    activeTint: Android.Color.dynamic.onSurface ?? (scheme === 'dark' ? '#f8f5ef' : '#101a32'),
    inactiveTint:
      Android.Color.dynamic.onSurfaceVariant ?? (scheme === 'dark' ? '#8f96a4' : '#55606e'),
    background:
      Android.Color.dynamic.surfaceContainer ?? (scheme === 'dark' ? '#111113' : '#f2f0eb'),
  }
}
