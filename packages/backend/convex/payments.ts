import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { paymentsApi } from "@disposabl/kit/server/payments/api";
import { billing } from "@disposabl/kit/server/payments/autumn";
import {
  autumnConfigured,
  autumnKey,
  status,
  storeReady,
  type Status,
} from "@disposabl/kit/server/payments/config";
import { catalog } from "../../../payments";
import { action, env } from "./_generated/server";
import { features } from "./features";
import { isDevDeployment } from "./lib/devEnv";

export { owner, storeAccount } from "@disposabl/kit/server/payments/accounts";
export const {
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
  origin: () => env.DISPOSABL_SITE_URL?.trim() || env.CONVEX_SITE_URL,
});

export const current = action({
  args: {},
  returns: status,
  handler: async (ctx): Promise<Status> => {
    const userId = await requireUserId(ctx);
    const secret = autumnConfigured(env, features.paymentsEnabled);
    if (!secret && features.paymentsEnabled && isDevDeployment()) {
      return {
        credits: 0,
        plan: null,
        source: null,
        sandbox: true,
        apple: storeReady(env, "apple"),
        google: storeReady(env, "google"),
      };
    }
    return billing(autumnKey(env, features.paymentsEnabled), userId, { catalog }).status(env);
  },
});
