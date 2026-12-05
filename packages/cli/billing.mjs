import { randomBytes } from "node:crypto";

const billingCodes = new Set(["BILLING_SUBSCRIBE", "BILLING_TOPUP"]);

export function cloudBillingReason(error) {
  const code = typeof error?.data === "string" ? error.data : error?.message;
  return billingCodes.has(code) ? code : null;
}

export function checkoutArguments(reason, options) {
  if (reason === "BILLING_SUBSCRIBE") {
    return { offer: options.billingPlan ?? "lite", requestId: randomBytes(32).toString("base64url") };
  }
  const input = String(options.topupAmount ?? "5");
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) throw new Error("Enter a top-up amount such as 5 or 12.75.");
  const [whole, fractional = ""] = input.split(".");
  const amountCents = Number(whole) * 100 + Number(fractional.padEnd(2, "0"));
  if (!Number.isSafeInteger(amountCents) || amountCents < 500) throw new Error("The minimum top-up is $5.");
  return { offer: "topup", amountCents, requestId: randomBytes(32).toString("base64url") };
}

export function stripeCheckoutUrl(value) {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://checkout.stripe.com" || url.username || url.password) {
    throw new Error("Disposabl did not return a valid Stripe checkout link.");
  }
  return url.href;
}
