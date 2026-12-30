import { Android } from 'one/android'

const dyn = (ok: boolean, read: () => string | undefined) => {
  if (!ok) return undefined
  try {
    return read()
  } catch {
    return undefined
  }
}

export function getAndroidTabBarColors(scheme: 'light' | 'dark', systemScheme: 'light' | 'dark') {
  const same = scheme === systemScheme
  const dark = scheme === 'dark'
  return {
    activeTint: dyn(same, () => Android.Color.dynamic.onSurface) ?? (dark ? '#f8f5ef' : '#101a32'),
    inactiveTint:
      dyn(same, () => Android.Color.dynamic.onSurfaceVariant) ?? (dark ? '#8f96a4' : '#55606e'),
    activeIndicator:
      dyn(same, () => Android.Color.dynamic.secondaryContainer) ?? (dark ? '#2a2c32' : '#e4e1d9'),
    background:
      dyn(same, () => Android.Color.dynamic.surfaceContainer) ?? (dark ? '#1c1d21' : '#efedf1'),
  }
}
