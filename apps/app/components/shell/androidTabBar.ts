export function getAndroidTabBarColors(
  scheme: 'light' | 'dark',
  _systemScheme?: 'light' | 'dark',
): {
  activeTint: string
  inactiveTint: string
  background: string
} {
  return {
    activeTint: scheme === 'dark' ? '#f8f5ef' : '#101a32',
    inactiveTint: scheme === 'dark' ? '#8f96a4' : '#55606e',
    background: scheme === 'dark' ? '#1c1d21' : '#efedf1',
  }
}
