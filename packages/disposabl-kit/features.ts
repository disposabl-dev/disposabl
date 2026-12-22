import project from '../../disposabl.json'

export { project }

const features: readonly string[] =
  'features' in project && Array.isArray(project.features) ? project.features : []
const platforms: readonly string[] =
  'platforms' in project && Array.isArray(project.platforms) ? project.platforms : []
export const apiEnabled = platforms.includes('api')
export const paymentsEnabled = features.includes('payments')
export const billingEnabled = paymentsEnabled || features.includes('billing')
export const authenticationEnabled = paymentsEnabled || features.includes('authentication')
export const mobileCallback = project.scheme.toLowerCase() + '://auth/callback'
export const iosBundleId = project.id
export const androidApplicationId =
  'androidId' in project && typeof project.androidId === 'string' && project.androidId
    ? project.androidId
    : project.id
export const macosBundleId =
  'macosId' in project && typeof project.macosId === 'string' && project.macosId
    ? project.macosId
    : project.id
export const appVersion =
  'version' in project && typeof project.version === 'string' && project.version
    ? project.version
    : '1.2.0'
export const developerName =
  'developerName' in project && typeof project.developerName === 'string' && project.developerName
    ? project.developerName
    : project.name
export const supportEmail =
  'supportEmail' in project && typeof project.supportEmail === 'string' && project.supportEmail
    ? project.supportEmail
    : undefined
