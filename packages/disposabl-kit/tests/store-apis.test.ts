import { afterEach, expect, test } from "bun:test";
import { decodeJwt, exportPKCS8, generateKeyPair, SignJWT } from "jose";
import { project } from "../features";
import { plans, topups } from "../payments";
import { verify } from "../server/payments/stores";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

test("Apple transaction IDs go only to the selected store for this app", async () => {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  const env = {
    APP_STORE_KEY_ID: "fixture",
    APP_STORE_ISSUER_ID: "issuer",
    APP_STORE_PRIVATE_KEY: (await exportPKCS8(privateKey)).replaceAll("\n", "\\n"),
  };
  const receipt = { token: "123", store: "apple", subscription: true } as const;
  for (const sandbox of [true, false]) {
    const transaction = {
      productId: plans[1].id,
      transactionId: receipt.token,
      bundleId: project.id,
      environment: sandbox ? "Sandbox" : "Production",
      appAccountToken: "ACCOUNT",
      quantity: 1,
      expiresDate: Date.now() + 3_600_000,
      type: "Auto-Renewable Subscription",
    };
    const signedTransactionInfo = await new SignJWT(transaction)
      .setProtectedHeader({ alg: "ES256" })
      .sign(privateKey);
    globalThis.fetch = (async (input, init) => {
      const host = sandbox ? "api.storekit-sandbox.apple.com" : "api.storekit.apple.com";
      expect(String(input)).toBe("https://" + host + "/inApps/v1/transactions/123");
      expect(init?.redirect).toBe("error");
      const bearer = new Headers(init?.headers).get("authorization")!;
      expect(decodeJwt(bearer.slice(7))).toMatchObject({
        bid: project.id,
        iss: "issuer",
        aud: "appstoreconnect-v1",
      });
      return Response.json({ signedTransactionInfo });
    }) as typeof fetch;
    const result = await verify(env, receipt, sandbox);
    expect(result.purchase).toMatchObject({ store: "apple", product: plans[1], account: "account" });
  }
});

test("Play verification waits for delivery before acknowledging subscriptions or consuming top-ups", async () => {
  const { privateKey } = await generateKeyPair("RS256", { extractable: true });
  const env = {
    GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify({
      client_email: "play@example.com",
      private_key: await exportPKCS8(privateKey),
    }),
  };
  const root =
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.yastai.disposabl/purchases/";
  for (const subscription of [false, true]) {
    const product = subscription ? plans[0] : topups[1]!;
    const type = subscription ? "subscriptions" : "products";
    const order = subscription
      ? {
          lineItems: [
            {
              productId: product.id,
              offerDetails: { basePlanId: "monthly" },
              latestSuccessfulOrderId: "GPA.test..1",
              expiryTime: new Date(Date.now() + 3600000).toISOString(),
            },
          ],
          subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
          externalAccountIdentifiers: { obfuscatedExternalAccountId: "account" },
        }
      : {
          productLineItem: [{ productId: product.id, productOfferDetails: { quantity: 1 } }],
          purchaseStateContext: { purchaseState: "PURCHASED" },
          obfuscatedExternalAccountId: "account",
        };
    const calls: string[] = [];
    globalThis.fetch = (async (input, init) => {
      calls.push(String(input));
      if (String(input) === "https://oauth2.googleapis.com/token")
        return Response.json({ access_token: "access" });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access");
      if (init?.method === "POST") return new Response(null, { status: 204 });
      return Response.json(order);
    }) as typeof fetch;
    const receipt = { store: "google", token: "store/token", subscription } as const;
    const result = await verify(env, receipt, false);
    expect(result.purchase).toMatchObject({ account: "account", product });
    expect(calls).toEqual(["https://oauth2.googleapis.com/token", root + type + "v2/tokens/store%2Ftoken"]);
    await result.finish!();
    expect(calls.at(-1)).toBe(
      root + type + "/" + product.id + "/tokens/store%2Ftoken:" + (subscription ? "acknowledge" : "consume"),
    );
    await expect(verify(env, receipt, true)).rejects.toThrow("could not be verified");
  }
});

test("only an explicit, current legacy restore can establish ownership, and an Apple ID alone is insufficient", async () => {
  const { verifyLegacyRestore } = await import("../server/payments/legacy");
  const { legacyPlan } = await import("../payments");
  const purchase = {
    store: "apple",
    product: legacyPlan,
    account: "45",
    order: "123",
    revoked: false,
    expires: Date.now() + 3600000,
  } as const;
  const receipt = { token: "123", subscription: true, store: "apple", restore: true } as const;
  await expect(verifyLegacyRestore(receipt, purchase, false)).rejects.toThrow("Missing signed");
  await expect(
    verifyLegacyRestore({ ...receipt, signedTransaction: "forged" }, purchase, false),
  ).rejects.toThrow();
  const play = { ...purchase, store: "google" as const };
  const token = { ...receipt, store: "google" as const };
  await verifyLegacyRestore(token, play, false);
  await expect(verifyLegacyRestore({ ...token, restore: false }, play, false)).rejects.toThrow("Restore");
  for (const bad of [{ revoked: true }, { expires: 0 }, { product: plans[0] }]) {
    await expect(verifyLegacyRestore(token, { ...play, ...bad }, false)).rejects.toThrow("Restore");
  }
});
