import project from '../../disposabl.json'

export { project }

const features: readonly string[] =
  'features' in project && Array.isArray(project.features) ? project.features : []
export const paymentsEnabled = features.includes('payments')
export const authenticationEnabled = paymentsEnabled || features.includes('authentication')
export const mobileCallback = project.scheme.toLowerCase() + '://auth/callback'
