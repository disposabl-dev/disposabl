import { expect, mock, test } from "bun:test";
import { plans, topups, type Receipt } from "../payments";

type PlayReceipt = { productId: string; token: string; pending: boolean };
let onUpdate: (status: string, items: PlayReceipt[]) => void;
let onActive: (state: string) => void;
const disconnect = mock(async () => {});
const buy = mock(async (_id: string, _subscription: boolean, _price: string, _account: string) => {});
const restore = mock(async (): Promise<PlayReceipt[]> => []);
const remove = mock(() => {});
const unsubscribe = mock(() => {});
mock.module("one", () => ({
  One: {
    AppState: {
      subscribe(cb: typeof onActive) {
        onActive = cb;
        return unsubscribe;
      },
    },
  },
}));
mock.module("../../../apps/app/native/PlayBilling.kt", () => ({
  PlayBillingHost: () => null,
  PlayBilling: {
    prices: async () => ({ [plans[0].id]: "€5", [topups[0]!.id]: "€4.99" }),
    onUpdate(cb: typeof onUpdate) {
      onUpdate = cb;
      return remove;
    },
    restore,
    buy,
    disconnect,
  },
}));
const { store } = await import("../client/payments/Store.android");
const events = {
  deliver: mock(async (_receipt: Receipt) => {}),
  restoreRequired: mock(),
  pending: mock(() => {}),
  cancel: mock(() => {}),
  fail: mock(() => {}),
};

test("Play passes the localized price, product type and account to native billing", async () => {
  const offers = await store.load();
  for (const item of [plans[0], topups[0]!]) {
    await store.buy(item, offers[item.id]!, "uuid", events);
  }
  expect(buy.mock.calls).toEqual([
    [plans[0].id, true, "€5", "uuid"],
    [topups[0]!.id, false, "€4.99", "uuid"],
  ]);
});

test("Play waits for approval, ignores a duplicate callback and recovers purchases on resume", async () => {
  const stop = store.listen(events);
  const item = { productId: plans[0].id, token: "paid", pending: false };
  onUpdate("cancelled", []);
  onUpdate("purchased", [{ ...item, pending: true }]);
  expect(events.cancel).toHaveBeenCalledTimes(1);
  expect(events.pending).toHaveBeenCalledTimes(1);
  expect(events.deliver).not.toHaveBeenCalled();
  onUpdate("purchased", [item]);
  onUpdate("purchased", [item]);
  expect(events.deliver.mock.calls).toEqual([[{ store: "google", token: "paid", subscription: true }]]);
  restore.mockResolvedValueOnce([{ ...item, productId: topups[0]!.id, token: "topup" }]);
  onActive("active");
  await Promise.resolve();
  expect(events.deliver).toHaveBeenLastCalledWith({ store: "google", token: "topup", subscription: false });
  stop();
  expect(remove).toHaveBeenCalled();
  expect(unsubscribe).toHaveBeenCalled();
  expect(disconnect).toHaveBeenCalled();
});

test("Play keeps the 750-credit plan out of new sales and restores its purchase token", async () => {
  const legacy = { productId: "credits_500_monthly", token: "legacy", pending: false };
  restore.mockResolvedValueOnce([legacy]).mockResolvedValueOnce([legacy]);
  buy.mockClear();
  await store.buy(plans[0], { price: "$5" }, "account", events);
  expect(events.restoreRequired).toHaveBeenCalledTimes(1);
  expect(buy).not.toHaveBeenCalled();
  await store.restore(events);
  expect(events.deliver).toHaveBeenLastCalledWith({
    store: "google",
    token: "legacy",
    subscription: true,
    restore: true,
  });
});
