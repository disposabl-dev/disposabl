export function getAndroidTabBarColors(scheme: 'light' | 'dark', _systemScheme?: 'light' | 'dark') {
  const dark = scheme === 'dark'
  return {
    activeTint: dark ? '#f8f5ef' : '#101a32',
    inactiveTint: dark ? '#8f96a4' : '#55606e',
    background: dark ? '#1c1d21' : '#efedf1',
  }
}
