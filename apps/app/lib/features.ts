import { resolveFeatures } from '@disposabl/kit/features'
import app from '../../../disposabl.json'

export { app }

export const features = resolveFeatures(app)

export const {
  apiEnabled,
  appleAppId,
  paymentsEnabled,
  billingEnabled,
  authenticationEnabled,
  mobileCallback,
  iosBundleId,
  androidApplicationId,
  macosBundleId,
  appVersion,
  developerName,
  supportEmail,
} = features
