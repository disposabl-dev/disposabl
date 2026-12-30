export function getAndroidTabBarColors(scheme: 'light' | 'dark', _systemScheme?: 'light' | 'dark') {
  const dark = scheme === 'dark'
  return {
    activeTint: dark ? '#f8f5ef' : '#101a32',
    inactiveTint: dark ? '#8f96a4' : '#55606e',
    activeIndicator: dark ? '#2a2c32' : '#e4e1d9',
    background: dark ? '#1c1d21' : '#efedf1',
  }
}
