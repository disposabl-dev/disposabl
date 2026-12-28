import { resolveFeatures } from "@disposabl/kit/features";
import app from "../../../disposabl.json";

export { app };

export const features = resolveFeatures(app);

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
