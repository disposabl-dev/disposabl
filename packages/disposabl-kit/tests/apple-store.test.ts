import { expect, mock, test } from "bun:test";
import { legacyPlan, plans, topups, type Receipt } from "../payments";

const plan = { id: "1", productId: plans[0].id };
const topup = { id: "2", productId: topups[0]!.id };
let owned: { id: string; productId: string; jws?: string }[] = [plan];
let unfinished: (typeof plan | typeof topup)[] = [];
const finishTransaction = mock(async (_id: string) => {});
mock.module("one", () => ({
  One: {
    Purchases: {
      sync: async () => {},
      getCurrentEntitlements: async () => owned,
      getUnfinishedTransactions: async () => unfinished,
      finishTransaction,
      purchase: async () => ({ status: "purchased", transaction: plan }),
    },
  },
}));
const { store } = await import("../client/payments/Store");

function events(deliver = mock(async (_receipt: Receipt) => {})) {
  finishTransaction.mockClear();
  return { deliver, restoreRequired: mock(), pending: mock(), cancel: mock(), fail: mock() };
}

test("restore rechecks an already finished subscription without finishing it again", async () => {
  unfinished = [topup];
  const callbacks = events();
  await store.restore(callbacks);
  expect(callbacks.deliver.mock.calls.map(([receipt]) => receipt.token)).toEqual(["1", "2"]);
  expect(finishTransaction.mock.calls).toEqual([["2"]]);
});

test("an unfinished entitlement is verified and finished only once before top-ups", async () => {
  unfinished = [topup, plan];
  const callbacks = events();
  await store.restore(callbacks);
  expect(callbacks.deliver.mock.calls.map(([receipt]) => receipt.token)).toEqual(["1", "2"]);
  expect(finishTransaction.mock.calls).toEqual([["1"], ["2"]]);
});

test("concurrent purchase callbacks share delivery and a failed verification can retry", async () => {
  const callbacks = events();
  callbacks.deliver.mockRejectedValueOnce(new Error("offline"));
  const buy = () => store.buy(plans[0], { price: "$5" }, "account", callbacks);
  await expect(buy()).rejects.toThrow("offline");
  expect(finishTransaction).not.toHaveBeenCalled();
  await Promise.all([buy(), buy()]);
  expect(callbacks.deliver).toHaveBeenCalledTimes(2);
  expect(finishTransaction.mock.calls).toEqual([["1"]]);
});

test("iOS offers restore instead of a second sale and sends signed proof on restore", async () => {
  owned = [{ id: "3", productId: legacyPlan.id, jws: "apple-proof" }];
  unfinished = [];
  const callbacks = events();
  await store.buy(plans[0], { price: "$5" }, "account", callbacks);
  expect(callbacks.restoreRequired).toHaveBeenCalledTimes(1);
  expect(callbacks.deliver).not.toHaveBeenCalled();
  await store.restore(callbacks);
  expect(callbacks.deliver).toHaveBeenCalledWith({
    store: "apple",
    token: "3",
    subscription: true,
    restore: true,
    signedTransaction: "apple-proof",
  });
  expect(finishTransaction).not.toHaveBeenCalled();
  owned = [plan];
});
