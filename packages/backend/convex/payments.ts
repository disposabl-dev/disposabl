import { paymentsApi } from "@disposabl/kit/server/payments/api";
import { catalog } from "../../../payments";
import { env } from "./_generated/server";
import { features } from "./features";

export { owner, storeAccount } from "@disposabl/kit/server/payments/accounts";
export const {
  current,
  open,
  prepare,
  sync,
  reconcile,
  checkCredits,
  deductCredits,
  balance,
  checkout,
  portal,
} = paymentsApi({
  env,
  features,
  catalog,
  origin: () =>
    env.PUBLISHING_WEBHOOK_ORIGIN?.trim() ||
    env.DISPOSABL_SITE_URL?.trim() ||
    env.CONVEX_SITE_URL,
});
