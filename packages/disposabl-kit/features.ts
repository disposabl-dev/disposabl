import config from '../../disposabl.json'

export function hasAuthentication(settings: unknown) {
  if (!settings || typeof settings !== 'object' || !('features' in settings)) return false
  const { features } = settings
  if (Array.isArray(features)) return features.includes('authentication')
  return (
    !!features &&
    typeof features === 'object' &&
    'authentication' in features &&
    features.authentication === true
  )
}

export const authenticationEnabled = hasAuthentication(config)
export const mobileCallback = config.scheme.toLowerCase() + '://auth/callback'
