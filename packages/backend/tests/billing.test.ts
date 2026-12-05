import { expect, test } from "bun:test";
import type { GetPlanResponse } from "autumn-js";
import { accountStatus, checkoutPlanMatches, safeStripeUrl } from "../../disposabl-kit/server/billing/index";
import { billingDecision, usageCredits, validRequestId, validTopupCents } from "../../disposabl-kit/server/billing/policy";

test("cloud prompts require more than ten remaining credits", () => {
  expect(billingDecision(10, false)).toBe("subscribe");
  expect(billingDecision(10, true)).toBe("topup");
  expect(billingDecision(11, true)).toBe("ready");
  expect(billingDecision(11, false)).toBe("ready");
  expect(billingDecision(null, true)).toBe("unavailable");
  expect(accountStatus("test", null, true)).toMatchObject({ credits: 0, monthlyActive: false, decision: "subscribe" });
});

test("agent metering charges one credit per started work minute", () => {
  expect(usageCredits(5_000, 5_000)).toBe(0);
  expect(usageCredits(5_000, 5_001)).toBe(1);
  expect(usageCredits(5_000, 65_000)).toBe(1);
  expect(usageCredits(5_000, 65_001)).toBe(2);
  expect(usageCredits(5_000, 605_001)).toBe(11);
});

test("web and CLI checkouts validate request IDs and custom top-ups", () => {
  expect(validRequestId(crypto.randomUUID())).toBe(true);
  expect(validRequestId("A".repeat(43))).toBe(true);
  expect(validRequestId("not-a-request-id")).toBe(false);
  expect(validTopupCents(499)).toBe(false);
  expect(validTopupCents(500)).toBe(true);
  expect(validTopupCents(1234)).toBe(true);
  expect(validTopupCents(500.01)).toBe(false);
  expect(validTopupCents(Infinity)).toBe(false);
  expect(safeStripeUrl("https://checkout.stripe.com/c/pay/cs_test_a", "checkout").hostname).toBe("checkout.stripe.com");
  expect(() => safeStripeUrl("https://checkout.stripe.com.example.net/c/pay/cs_test_a", "checkout")).toThrow();
});

test("only the advertised recurring and non-expiring Autumn products are eligible", () => {
  const feature = { featureId: "disposabl_credits", unlimited: false, included: 500, reset: { interval: "month" } };
  const lite = { id: "disposabl_monthly", items: [feature], price: { interval: "month", amount: 5 } } as GetPlanResponse;
  const factory = { ...lite, id: "disposabl_factory", price: { interval: "month", amount: 99 },
    items: [{ ...feature, included: 10_000 }] } as GetPlanResponse;
  const pack = { ...lite, id: "disposabl_topup", addOn: true, price: null, items: [{
    ...feature, included: 0, reset: null,
    price: { interval: "one_off", amount: 0.01, billingMethod: "prepaid", billingUnits: 1 },
  }] } as GetPlanResponse;

  expect(checkoutPlanMatches(lite, "lite", 500)).toBe(true);
  expect(checkoutPlanMatches(factory, "factory", 500)).toBe(true);
  expect(checkoutPlanMatches({ ...lite, items: [{ ...lite.items[0], included: 750 }] }, "lite", 500)).toBe(false);
  expect(checkoutPlanMatches(pack, "topup", 2345)).toBe(true);
  expect(checkoutPlanMatches({ ...pack, items: [{ ...pack.items[0], expiry: { duration: "month", length: 1 } }] }, "topup", 2345)).toBe(false);
  expect(checkoutPlanMatches({ ...pack, items: [{ ...pack.items[0], reset: lite.items[0].reset }] }, "topup", 2345)).toBe(false);
});
