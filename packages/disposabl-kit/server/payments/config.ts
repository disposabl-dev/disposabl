import { ConvexError, v, type Infer } from "convex/values";
import { paymentsEnabled } from "../../features";
import type { Store } from "../../payments";

const optional = v.optional(v.string());
export const paymentEnv = {
  AUTUMN_SECRET_KEY: optional,
  APP_STORE_ISSUER_ID: optional,
  APP_STORE_KEY_ID: optional,
  APP_STORE_PRIVATE_KEY: optional,
  GOOGLE_PLAY_SERVICE_ACCOUNT: optional,
  STORE_TEST_MODE: optional,
  STORE_WEBHOOK_SECRET: optional,
};

export type PaymentEnv = { [K in keyof typeof paymentEnv]?: string };
export const mobileStore = v.union(v.literal("apple"), v.literal("google"));
export const receipt = v.object({
  store: mobileStore,
  token: v.string(),
  subscription: v.boolean(),
  restore: v.optional(v.boolean()),
  signedTransaction: v.optional(v.string()),
});

export const status = v.object({
  credits: v.number(),
  plan: v.union(v.string(), v.null()),
  source: v.union(mobileStore, v.literal("test"), v.literal("web"), v.null()),
  sandbox: v.boolean(),
  apple: v.boolean(),
  google: v.boolean(),
  testStores: v.array(mobileStore),
});
export type Status = Infer<typeof status>;

export function autumnKey(env: PaymentEnv) {
  if (!paymentsEnabled) throw new ConvexError("Payments are disabled.");
  const key = env.AUTUMN_SECRET_KEY?.trim();
  if (!key || !/^am_sk_(test|live)_/.test(key)) {
    throw new ConvexError("Configure AUTUMN_SECRET_KEY on the Convex deployment.");
  }
  return key;
}

export function autumnConfigured(env: PaymentEnv): string | null {
  if (!paymentsEnabled) return null;
  const key = env.AUTUMN_SECRET_KEY?.trim();
  return key && /^am_sk_(test|live)_/.test(key) ? key : null;
}

export function storeReady(env: PaymentEnv, store: Store) {
  return store === "apple"
    ? !!(env.APP_STORE_ISSUER_ID && env.APP_STORE_KEY_ID && env.APP_STORE_PRIVATE_KEY)
    : !!env.GOOGLE_PLAY_SERVICE_ACCOUNT;
}

// A missing key, a partial setup, or a native store error must never enable
// simulated purchases. The server opts in separately for test deployments.
export function testStoreEnabled(env: PaymentEnv, store: Store) {
  if (
    env.STORE_TEST_MODE !== "simulate" ||
    !env.AUTUMN_SECRET_KEY?.trim().startsWith("am_sk_test_")
  ) {
    return false;
  }
  return store === "apple"
    ? !(env.APP_STORE_ISSUER_ID || env.APP_STORE_KEY_ID || env.APP_STORE_PRIVATE_KEY)
    : !env.GOOGLE_PLAY_SERVICE_ACCOUNT;
}
