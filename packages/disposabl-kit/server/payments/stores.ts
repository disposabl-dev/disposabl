import { ConvexError } from "convex/values";
import { decodeJwt, importPKCS8, SignJWT } from "jose";
import { project } from "../../features";
import { legacyPlan, storeProductFor, type Receipt } from "../../payments";
import type { VerifiedPurchase } from "./autumn";
import { storeReady, type PaymentEnv } from "./config";

function valid(condition: unknown): asserts condition {
  if (!condition) throw new ConvexError("Store purchase could not be verified.");
}

async function lookup(url: string, token: string) {
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
  });
  valid(response.ok);
  return response.json();
}

export function applePurchase(
  data: Record<string, unknown>,
  transaction: string,
  sandbox: boolean,
): VerifiedPurchase {
  const product = storeProductFor(String(data.productId));
  valid(product && data.transactionId === transaction && data.bundleId === project.id);
  valid(data.environment === (sandbox ? "Sandbox" : "Production"));
  valid(data.quantity === 1);
  const legacy = product === legacyPlan;
  const owner = legacy ? data.originalTransactionId : data.appAccountToken;
  valid(typeof owner === "string" && owner.length > 0);
  if (legacy) valid(/^\d{1,32}$/.test(owner) && data.inAppOwnershipType === "PURCHASED");
  const subscription = "name" in product;
  valid(data.type === (subscription ? "Auto-Renewable Subscription" : "Consumable"));
  const expires = subscription ? Number(data.expiresDate) : undefined;
  if (subscription) valid(Number.isSafeInteger(expires));
  return {
    store: "apple",
    account: owner.toLowerCase(),
    product,
    order: transaction,
    expires,
    revoked: data.revocationDate != null || data.isUpgraded === true,
  };
}

async function apple(env: PaymentEnv, transaction: string, sandbox: boolean) {
  valid(/^\d{1,32}$/.test(transaction));
  const key = await importPKCS8(env.APP_STORE_PRIVATE_KEY!.replaceAll("\\n", "\n"), "ES256");
  const jwt = await new SignJWT({ bid: project.id })
    .setProtectedHeader({ alg: "ES256", kid: env.APP_STORE_KEY_ID, typ: "JWT" })
    .setIssuer(env.APP_STORE_ISSUER_ID!)
    .setAudience("appstoreconnect-v1")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key);
  const host = sandbox ? "api.storekit-sandbox.apple.com" : "api.storekit.apple.com";
  // Only decode the JWS returned directly by Apple's authenticated HTTPS API.
  // Neither the device nor a notification supplies trusted transaction fields.
  const result = await lookup(`https://${host}/inApps/v1/transactions/${transaction}`, jwt);
  return { purchase: applePurchase(decodeJwt(result.signedTransactionInfo), transaction, sandbox) };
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
  valid(!!(data.testPurchase || data.testPurchaseContext) === sandbox);
  if (subscription) {
    const item = data.lineItems?.[0];
    valid(item && data.lineItems?.length === 1 && item.latestSuccessfulOrderId);
    const product = storeProductFor(item.productId);
    valid(product && "name" in product && item.offerDetails?.basePlanId === "monthly");
    const account =
      product === legacyPlan ? tokenHash : data.externalAccountIdentifiers?.obfuscatedExternalAccountId;
    valid(account);
    const expires = Date.parse(item.expiryTime);
    valid(Number.isSafeInteger(expires));
    const state = data.subscriptionState;
    valid(state && !state.includes("PENDING") && !state.includes("UNSPECIFIED"));
    return {
      store: "google",
      account,
      product,
      expires,
      order: item.latestSuccessfulOrderId,
      // Cancellation keeps access until the end of the paid period.
      revoked: ![
        "SUBSCRIPTION_STATE_ACTIVE",
        "SUBSCRIPTION_STATE_CANCELED",
        "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
      ].includes(state),
    };
  }
  const account = data.obfuscatedExternalAccountId;
  const item = data.productLineItem?.[0];
  valid(account && item && data.productLineItem?.length === 1);
  const product = storeProductFor(item.productId);
  valid(product && !("name" in product) && (item.productOfferDetails?.quantity ?? 1) === 1);
  const state = data.purchaseStateContext?.purchaseState;
  valid(state === "PURCHASED" || state === "CANCELLED");
  return { store: "google", account, product, order: tokenHash, revoked: state === "CANCELLED" };
}

export async function verify(
  env: PaymentEnv,
  receipt: Receipt,
  sandbox: boolean,
): Promise<{
  purchase: VerifiedPurchase;
  finish?: () => Promise<void>;
}> {
  const { token, store, subscription } = receipt;
  valid(storeReady(env, store) && token.length > 0 && token.length < 4096);
  if (store === "apple") return apple(env, token, sandbox);
  valid(token !== "." && token !== "..");
  const auth = await googleAuth(env.GOOGLE_PLAY_SERVICE_ACCOUNT!);
  const base =
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" +
    encodeURIComponent(project.androidId) +
    "/purchases/";
  const path = subscription ? "subscriptions" : "products";
  const suffix = "/tokens/" + encodeURIComponent(token);
  const data: PlayOrder = await lookup(base + path + "v2" + suffix, auth);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const tokenHash = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  const purchase = googlePurchase(data, subscription, sandbox, tokenHash);
  return {
    purchase,
    async finish() {
      if (purchase.revoked || (purchase.expires && purchase.expires <= Date.now())) return;
      if (subscription && data.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") return;
      if (
        !subscription &&
        data.productLineItem?.[0]?.productOfferDetails?.consumptionState === "CONSUMPTION_STATE_CONSUMED"
      )
        return;
      const operation = subscription ? ":acknowledge" : ":consume";
      const response = await fetch(base + path + "/" + purchase.product.id + suffix + operation, {
        method: "POST",
        headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
        body: subscription ? "{}" : undefined,
      });
      valid(response.ok);
    },
  };
}

// A push is only a hint to re-read Apple or Google. Never apply a plan,
// user ID, price, status or credit amount from the notification.
export function notification(body: any): Receipt | null {
  if (body.signedPayload) {
    const { data } = decodeJwt(body.signedPayload) as { data?: { signedTransactionInfo?: string } };
    if (!data?.signedTransactionInfo) return null;
    const { transactionId } = decodeJwt(data.signedTransactionInfo);
    valid(typeof transactionId === "string");
    return { store: "apple", token: transactionId, subscription: false };
  }
  const push = JSON.parse(atob(body.message.data));
  if (push.packageName !== project.androidId) return null;
  const event =
    push.subscriptionNotification ?? push.oneTimeProductNotification ?? push.voidedPurchaseNotification;
  if (!event?.purchaseToken) return null;
  return {
    store: "google",
    token: event.purchaseToken,
    subscription: !!push.subscriptionNotification || event.productType === 1,
  };
}
