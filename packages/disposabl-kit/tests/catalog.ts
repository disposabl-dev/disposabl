import { subscriptions } from "../payments";

import { autumnPlanId } from "../server/payments/autumn";

export function catalog(id: string, sandbox = true) {
  const plan = subscriptions.find((entry) => autumnPlanId(entry, sandbox) === id);
  return {
    id,
    active: true,
    archived: false,
    add_on: !plan,
    price: plan ? { amount: plan.dollars, interval: "month" } : null,
    items: [
      {
        feature_id: "disposabl_credits",
        included: plan?.credits ?? 0,
        reset: { interval: plan ? "month" : "one_off" },
        price: plan
          ? null
          : { amount: 0.01, billing_units: 1, billing_method: "prepaid", interval: "one_off" },
      },
    ],
  };
}
