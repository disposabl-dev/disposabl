import { resolveFeatures } from "@disposabl/kit/features";
import project from "../../../disposabl.json";

export { project };

export const features = resolveFeatures(project);

export const {
  apiEnabled,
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
} = features;
