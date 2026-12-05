export const minimumCredits = 10;
export const minimumTopupCents = 500;
export const billingPlans = { lite: "disposabl_monthly", factory: "disposabl_factory", topup: "disposabl_topup" };

export const billingPrices = {
  currency: "USD", monthlyAmount: 5, monthlyCredits: 500,
  factoryAmount: 99, factoryCredits: 10_000, topupAmount: 5, topupCredits: minimumTopupCents,
};

export function billingDecision(credits: number | null, subscribed: boolean) {
  if (credits === null || !Number.isFinite(credits)) return "unavailable";
  if (credits > minimumCredits) return "ready";
  return subscribed ? "topup" : "subscribe";
}

export function validRequestId(value: string) {
  return /^[a-f0-9-]{36}$/.test(value) || /^[a-zA-Z0-9_-]{43}$/.test(value);
}

export function validTopupCents(amount: number) {
  return Number.isSafeInteger(amount) && amount >= minimumTopupCents;
}

export function usageCredits(startedAt: number, endedAt: number) {
  return Math.ceil(Math.max(0, endedAt - startedAt) / 60_000);
}

export function billingHttpStatus(code: string) {
  switch (code) {
    case "BILLING_SUBSCRIBE":
    case "BILLING_TOPUP":
      return 402;
    case "BILLING_PENDING":
    case "BILLING_CHECKOUT_COMPLETE":
    case "BILLING_SUBSCRIPTION_EXISTS":
      return 409;
    case "BILLING_OFFER_UNAVAILABLE":
    case "BILLING_UNAVAILABLE":
      return 503;
  }
}
