import { Android } from 'one/android'

function readDynamicColor(read: () => string | undefined): string | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

export function getAndroidTabBarColors(
  scheme: 'light' | 'dark',
  systemScheme: 'light' | 'dark',
): {
  activeTint: string
  inactiveTint: string
  background: string
} {
  const matchesSystem = scheme === systemScheme
  return {
    activeTint:
      (matchesSystem ? readDynamicColor(() => Android.Color.dynamic.onSurface) : undefined) ??
      (scheme === 'dark' ? '#f8f5ef' : '#101a32'),
    inactiveTint:
      (matchesSystem
        ? readDynamicColor(() => Android.Color.dynamic.onSurfaceVariant)
        : undefined) ?? (scheme === 'dark' ? '#8f96a4' : '#55606e'),
    background:
      (matchesSystem
        ? readDynamicColor(() => Android.Color.dynamic.surfaceContainer)
        : undefined) ?? (scheme === 'dark' ? '#1c1d21' : '#efedf1'),
  }
}
