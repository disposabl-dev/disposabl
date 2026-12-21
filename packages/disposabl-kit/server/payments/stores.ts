import { ConvexError } from "convex/values";
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import { androidApplicationId, iosBundleId } from "../../features";
import { isSubscription, storeProductFor, type Receipt } from "../../payments";
import type { VerifiedPurchase } from "./autumn";
import { storeReady, type PaymentEnv } from "./config";

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ConvexError("Store purchase could not be verified.");
}

async function lookup(url: string, token: string, allowNotFound = false) {
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
  });
  if (allowNotFound && response.status === 404) return null;
  valid(response.ok);
  return response.json();
}

export function applePurchase(
  data: Record<string, unknown>,
  transaction: string,
  sandbox: boolean,
): VerifiedPurchase {
  const product = storeProductFor(String(data.productId));
  valid(product && data.transactionId === transaction && data.bundleId === iosBundleId);
  valid(data.environment === (sandbox ? "Sandbox" : "Production"));
  const subscription = isSubscription(product);
  valid(data.quantity === 1 || (subscription && data.quantity == null));
  const appToken = typeof data.appAccountToken === "string" && data.appAccountToken.length > 0
    ? data.appAccountToken
    : null;
  // StoreKit 2 renewals, upgrades, and legacy subscriptions may omit appAccountToken;
  // allow ownership binding via Apple-signed JWS verification for any subscription.
  const legacyOwnership = !appToken && subscription;
  const owner = appToken ?? (legacyOwnership ? data.originalTransactionId : null);
  valid(typeof owner === "string" && owner.length > 0);
  if (legacyOwnership) valid(/^\d{1,32}$/.test(owner) && data.inAppOwnershipType === "PURCHASED");
  valid(data.type === (subscription ? "Auto-Renewable Subscription" : "Consumable"));
  const expires = subscription ? Number(data.expiresDate) : undefined;
  if (subscription) valid(Number.isSafeInteger(expires));
  return {
    store: "apple",
    account: owner.toLowerCase(),
    legacyOwnership,
    sandbox,
    product,
    order: transaction,
    expires,
    revoked: data.revocationDate != null || data.isUpgraded === true,
  };
}

async function apple(env: PaymentEnv, transaction: string, sandbox: boolean) {
  valid(/^\d{1,32}$/.test(transaction));
  const key = await importPKCS8(env.APP_STORE_PRIVATE_KEY!.replaceAll("\\n", "\n"), "ES256");
  const jwt = await new SignJWT({ bid: iosBundleId })
    .setProtectedHeader({ alg: "ES256", kid: env.APP_STORE_KEY_ID, typ: "JWT" })
    .setIssuer(env.APP_STORE_ISSUER_ID!)
    .setAudience("appstoreconnect-v1")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
  // Only decode the JWS returned directly by Apple's authenticated HTTPS API.
  // Neither the device nor a notification supplies trusted transaction fields.
  // Per Apple App Store Review guidelines, production deployments check Production
  // first and fall back to Sandbox on 404 (for TestFlight & App Review purchases).
  if (sandbox) {
    const result = await lookup(`https://api.storekit-sandbox.apple.com/inApps/v1/transactions/${transaction}`, jwt);
    return { purchase: applePurchase(decodeJwt(result.signedTransactionInfo), transaction, true) };
  }
  const prod = await lookup(`https://api.storekit.apple.com/inApps/v1/transactions/${transaction}`, jwt, true);
  if (prod) {
    return { purchase: applePurchase(decodeJwt(prod.signedTransactionInfo), transaction, false) };
  }
  const sbx = await lookup(`https://api.storekit-sandbox.apple.com/inApps/v1/transactions/${transaction}`, jwt);
  return { purchase: applePurchase(decodeJwt(sbx.signedTransactionInfo), transaction, true) };
}

async function googleAuth(credentials: string) {
  const { client_email, private_key } = JSON.parse(credentials);
  const endpoint = "https://oauth2.googleapis.com/token";
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/androidpublisher" })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(client_email)
    .setAudience(endpoint)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(await importPKCS8(private_key, "RS256"));
  const response = await fetch(endpoint, {
    method: "POST",
    body: new URLSearchParams({ assertion, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" }),
  });
  valid(response.ok);
  const { access_token } = await response.json();
  valid(typeof access_token === "string");
  return access_token;
}

type PlayOrder = {
  testPurchase?: object;
  testPurchaseContext?: object;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  obfuscatedExternalAccountId?: string;
  subscriptionState?: string;
  acknowledgementState?: string;
  purchaseStateContext?: { purchaseState: string };
  lineItems?: {
    productId: string;
    expiryTime: string;
    latestSuccessfulOrderId: string;
    offerDetails?: { basePlanId: string };
  }[];
  productLineItem?: {
    productId: string;
    productOfferDetails?: { quantity: number; consumptionState: string };
  }[];
};

export function googlePurchase(
  data: PlayOrder,
  subscription: boolean,
  sandbox: boolean,
  tokenHash: string,
): VerifiedPurchase {
  const isTestPurchase = !!(data.testPurchase || data.testPurchaseContext);
  // Test deployments must never accept real production purchases. Production deployments
  // accept both live purchases and Play Console license-tester purchases (for Internal Testing & Review).
  if (sandbox) valid(isTestPurchase);
  if (subscription) {
    const item = data.lineItems?.[0];
    valid(item && data.lineItems?.length === 1 && item.latestSuccessfulOrderId);
    const product = storeProductFor(item.productId);
    valid(product && isSubscription(product) && item.offerDetails?.basePlanId === "monthly");
    const externalAccount = data.externalAccountIdentifiers?.obfuscatedExternalAccountId;
    const legacyOwnership = !externalAccount && isSubscription(product);
    const account = externalAccount || (legacyOwnership ? tokenHash : undefined);
    valid(account);
    const expires = Date.parse(item.expiryTime);
    valid(Number.isSafeInteger(expires));
    return {
      store: "google",
      account,
      legacyOwnership,
      sandbox: isTestPurchase,
      product,
      order: item.latestSuccessfulOrderId,
      expires,
      revoked: data.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED",
    };
  }
  const item = data.productLineItem?.[0];
  valid(item && data.productLineItem?.length === 1);
  const product = storeProductFor(item.productId);
  valid(product && !isSubscription(product) && data.obfuscatedExternalAccountId);
  valid((item.productOfferDetails?.quantity ?? 1) === 1);
  const state = data.purchaseStateContext?.purchaseState;
  valid(state === "PURCHASED" || state === "CANCELLED");
  return {
    store: "google",
    account: data.obfuscatedExternalAccountId,
    legacyOwnership: false,
    sandbox: isTestPurchase,
    product,
    order: tokenHash,
    revoked: state === "CANCELLED",
  };
}

async function google(env: PaymentEnv, token: string, subscription: boolean, sandbox: boolean) {
  valid(/^[A-Za-z0-9._-]{16,512}$/.test(token));
  const access = await googleAuth(env.GOOGLE_PLAY_SERVICE_ACCOUNT!);
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(androidApplicationId)}/purchases`;
  const kind = subscription ? "subscriptionsv2" : "productsv2";
  const data: PlayOrder = await lookup(`${base}/${kind}/tokens/${encodeURIComponent(token)}`, access);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  const purchase = googlePurchase(data, subscription, sandbox, tokenHash);
  const finish = async () => {
    if (purchase.revoked) return;
    if (subscription) {
      if (data.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") return;
      const url = `${base}/subscriptions/${encodeURIComponent(purchase.product.id)}/tokens/${encodeURIComponent(token)}:acknowledge`;
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" },
        body: "{}",
        redirect: "error",
      });
      valid(response.ok);
    } else {
      if (data.productLineItem?.[0]?.productOfferDetails?.consumptionState === "CONSUMPTION_STATE_CONSUMED") return;
      const url = `${base}/products/${encodeURIComponent(purchase.product.id)}/tokens/${encodeURIComponent(token)}:consume`;
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: "Bearer " + access },
        redirect: "error",
      });
      valid(response.ok);
    }
  };
  return { purchase, finish };
}

export async function verify(
  env: PaymentEnv,
  receipt: Receipt,
  sandbox: boolean,
): Promise<{ purchase: VerifiedPurchase; finish?: () => Promise<void> }> {
  if (!storeReady(env, receipt.store)) throw new ConvexError("Store purchases are unavailable.");
  return receipt.store === "apple"
    ? apple(env, receipt.token, sandbox)
    : google(env, receipt.token, receipt.subscription, sandbox);
}

// Notifications only supply a lookup key. Reconcile still fetches the verified
// transaction from Apple or Google before changing any balance.
export function notification(body: Record<string, unknown>): Receipt | null {
  try {
    if (typeof body.signedPayload === "string") {
      const payload = decodeJwt(body.signedPayload) as { data?: { signedTransactionInfo?: string } };
      if (!payload.data?.signedTransactionInfo) return null;
      const tx = decodeJwt(payload.data.signedTransactionInfo);
      if (typeof tx.transactionId !== "string" || tx.bundleId !== iosBundleId) return null;
      const product = storeProductFor(String(tx.productId));
      if (!product) return null;
      return { store: "apple", token: tx.transactionId, subscription: isSubscription(product) };
    }
    const raw = (body.message as { data?: unknown } | undefined)?.data;
    if (typeof raw !== "string") return null;
    const message = JSON.parse(Buffer.from(raw, "base64").toString()) as {
      packageName?: string;
      subscriptionNotification?: { purchaseToken?: string };
      oneTimeProductNotification?: { purchaseToken?: string };
      voidedPurchaseNotification?: { purchaseToken?: string; productType?: number };
    };
    if (message.packageName !== androidApplicationId) return null;
    if (message.subscriptionNotification?.purchaseToken) {
      return { store: "google", token: message.subscriptionNotification.purchaseToken, subscription: true };
    }
    if (message.oneTimeProductNotification?.purchaseToken) {
      return { store: "google", token: message.oneTimeProductNotification.purchaseToken, subscription: false };
    }
    if (message.voidedPurchaseNotification?.purchaseToken) {
      return {
        store: "google",
        token: message.voidedPurchaseNotification.purchaseToken,
        subscription: message.voidedPurchaseNotification.productType === 1,
      };
    }
  } catch {
    return null;
  }
  return null;
}
