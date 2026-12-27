import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register } from "@convex-dev/state-machines/test";
import { signFeedbackToken } from "@disposabl/kit/server/feedback";
import { relayUrl } from "@disposabl/kit/server/notifications/schema";
import { convexTest } from "convex-test";
import { defineSchema } from "convex/server";
import { afterEach, expect, test } from "vitest";
import { internal } from "../convex/_generated/api";
import { sealSecret } from "../convex/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob([
  "../convex/**/*.{ts,js}",
  "!../convex/components/**",
]);
const saved = {
  fetch: globalThis.fetch,
  cloud: process.env.CONVEX_CLOUD_URL,
  key: process.env.CONNECTIONS_ENCRYPTION_KEY,
};
afterEach(() => {
  globalThis.fetch = saved.fetch;
  if (!saved.cloud) delete process.env.CONVEX_CLOUD_URL;
  else process.env.CONVEX_CLOUD_URL = saved.cloud;
  if (!saved.key) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
  else process.env.CONNECTIONS_ENCRYPTION_KEY = saved.key;
});

async function setup() {
  process.env.CONVEX_CLOUD_URL = "https://pulse-prod.convex.cloud";
  process.env.CONNECTIONS_ENCRYPTION_KEY = btoa(
    "0123456789abcdef0123456789abcdef",
  );
  const t = convexTest(schema, modules);
  register(t);
  rateLimiterTest.register(t);
  for (const name of ["staticHosting", "mcp"])
    t.registerComponent(name, defineSchema({}), {
      "./_generated/api.js": async () => ({}),
    });
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const token = await sealSecret(userId, "googleCloud:alice", "mockToken");
  const appId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("apps", {
      userId,
      idempotencyKey: "1",
      name: "Pulse",
      platforms: ["android"],
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug: "pulse",
        github: {
          owner: "test",
          installationId: "1",
          repoName: "pulse",
          repositoryId: 9,
        },
        convex: {
          teamId: 1,
          projectId: 2,
          deploymentName: "pulse-prod",
          siteUrl: "https://pulse-prod.convex.site",
        },
        readyAt: Date.now(),
      },
    });
    await ctx.db.insert("connections", {
      userId,
      googleCloud: {
        email: "sample@example.org",
        subject: "alice",
        accessToken: token,
        scopes: [],
        connectedAt: Date.now(),
      },
    });
    return id;
  });
  const [job] = await t.mutation(
    internal.notifications.internal.prepareEnable,
    {
      appId,
      userId,
      platforms: ["android"],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
      waiting: [],
      webOnly: false,
    },
  );
  await t.mutation(internal.notifications.internal.finishProvision, {
    providerId: job.providerId,
    opSeq: job.opSeq,
    result: {
      ok: true,
      syncedGithub: true,
      targetId: "dev.pulse",
      androidPush: {
        packageName: "dev.pulse",
        androidAppId: "a",
        projectId: "own-project",
        projectNumber: "33",
      },
    },
  });
  const requests: string[] = [];
  const jwks = await t.jwks();
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    requests.push(path);
    if (path.endsWith("jwks.json")) return Response.json(jwks);
    if (new Headers(init?.headers).get("authorization") !== "Bearer mockToken")
      return new Response(null, { status: 403 });
    if (
      JSON.parse(String(init?.body)).message.android.restricted_package_name !==
      "dev.pulse"
    )
      throw Error("wrong Android package");
    return Response.json({ name: "projects/own-project/messages/ok" });
  }) as typeof fetch;
  const body = JSON.stringify({
    deliveryId: "delivery",
    attempt: 1,
    notificationId: "item",
    expiresAt: Date.now() + 60000,
    content: { title: "Test", body: "Event", url: "/orders/1" },
    endpoint: { platform: "android", token: "a".repeat(64) },
  });
  const sign = (raw: string, audience = relayUrl) =>
    t.run(() =>
      signFeedbackToken({ audience, reportId: "delivery", body: raw }),
    );
  const send = (jwt: string, raw = body) =>
    t.fetch("/api/notifications", {
      method: "POST",
      body: raw,
      headers: {
        Authorization: "Bearer " + jwt,
        "Content-Type": "application/json",
      },
    });
  return { t, userId, appId, sign, send, body, requests };
}

test("private unpublished app can send a signed alert only to its provisioned project and replays do not send twice", async () => {
  const { sign, send, body, requests } = await setup();
  const jwt = await sign(body);
  const first = await send(jwt);
  expect(await first.json()).toMatchObject({
    status: "accepted",
    providerId: "projects/own-project/messages/ok",
  });
  expect(await (await send(jwt)).json()).toMatchObject({ status: "accepted" });
  expect(requests.filter((x) => !x.endsWith("jwks.json"))).toEqual([
    "https://fcm.googleapis.com/v1/projects/own-project/messages:send",
  ]);
});
test("unregistered issuers, disabled providers, body changes and cross-route JWTs cannot dispatch", async () => {
  const { t, userId, appId, sign, send, body, requests } = await setup();
  const jwt = await sign(body);
  expect((await send(jwt, body + " ")).status).toBe(401);
  expect(
    (await send(await sign(body, "https://www.disposabl.dev/api/feedback")))
      .status,
  ).toBe(401);
  expect(
    await t.query(internal.notifications.relay.lookup, {
      issuer: "https://other.convex.cloud",
    }),
  ).toBeNull();
  await t.mutation(internal.notifications.internal.disable, { userId, appId });
  expect(await (await send(jwt)).json()).toMatchObject({
    status: "failed",
    code: "provider_disabled",
  });
  expect(requests.filter((x) => !x.endsWith("jwks.json"))).toEqual([]);
});

test("a retried attempt waits for its predecessor and a final receipt wins over later attempts", async () => {
  const { t, appId } = await setup();
  const reserve = (attempt: number, digest: string) =>
    t.mutation(internal.notifications.relay.reserve, {
      appId,
      deliveryId: "notify",
      attempt,
      digest,
    });
  const first = await reserve(1, "first");
  expect((await reserve(1, "other")).result?.code).toBe("delivery_conflict");
  expect((await reserve(2, "second")).result?.code).toBe("in_flight");
  await t.mutation(internal.notifications.relay.record, {
    receipt: first.receipt!,
    result: { status: "retry", code: "unavailable" },
  });
  const second = await reserve(2, "second");
  await t.mutation(internal.notifications.relay.record, {
    receipt: second.receipt!,
    result: { status: "accepted", code: "apns" },
  });
  expect((await reserve(3, "third")).result?.status).toBe("accepted");
  expect((await reserve(1, "first")).result?.status).toBe("accepted");
});

test("TestFlight requires production APNs even if sandbox is configured", async () => {
  const { t, userId, appId, sign, send, body, requests } = await setup();
  const [job] = await t.mutation(
    internal.notifications.internal.prepareEnable,
    {
      userId,
      appId,
      platforms: ["ios"],
      webOnly: false,
      waiting: [],
      start: [{ provider: "applePush", targetId: "dev.pulse" }],
    },
  );
  await t.mutation(internal.notifications.internal.finishProvision, {
    providerId: job.providerId,
    opSeq: job.opSeq,
    result: {
      ok: true,
      targetId: "dev.pulse",
      applePush: {
        teamId: "TEAM123456",
        bundleId: "dev.pulse",
        bundleResourceId: "app-resource",
      },
    },
  });
  const privateKey = await sealSecret(userId, "apns:sandbox", "unused");
  await t.run(async (ctx) => {
    const account = await ctx.db.query("connections").unique();
    await ctx.db.patch("connections", account!._id, {
      apns: {
        teamId: "TEAM123456",
        sandbox: { keyId: "TEST123456", privateKey },
      },
    });
  });
  const ios = JSON.stringify({
    ...JSON.parse(body),
    endpoint: {
      platform: "ios",
      environment: "production",
      token: "a".repeat(64),
    },
    receiptToken: "tok_1234567890abcdef",
    receiptUrl: "https://pulse-prod.convex.site/notifications/receipt",
  });
  expect(await (await send(await sign(ios), ios)).json()).toEqual({
    status: "failed",
    code: "check_apns_production",
  });
  // Verified custom domains on the app are also valid receiptUrl origins; unverified/foreign domains are rejected.
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("domains", {
      userId,
      appId,
      hostname: "pulse.example.com",
      apexDomain: "example.com",
      isApex: false,
      deploymentName: "pulse-prod",
      state: {
        kind: "verified",
        verifiedAt: now,
        lastCheckedAt: now,
      },
    });
    await ctx.db.insert("domains", {
      userId,
      appId,
      hostname: "pending.example.com",
      apexDomain: "example.com",
      isApex: false,
      deploymentName: "pulse-prod",
      state: {
        kind: "unverified",
        lastCheckedAt: now,
        nextCheckAt: now + 60000,
        checkCount: 1,
      },
    });
  });
  const customDomainIos = JSON.stringify({
    ...JSON.parse(ios),
    deliveryId: "delivery-custom",
    receiptUrl: "https://pulse.example.com/notifications/receipt",
  });
  const signCustom = (raw: string, reportId = "delivery-custom") =>
    t.run(() =>
      signFeedbackToken({ audience: relayUrl, reportId, body: raw }),
    );
  expect(
    await (await send(await signCustom(customDomainIos), customDomainIos)).json(),
  ).toEqual({
    status: "failed",
    code: "check_apns_production",
  });
  const pendingDomainIos = JSON.stringify({
    ...JSON.parse(ios),
    receiptUrl: "https://pending.example.com/notifications/receipt",
  });
  expect(
    (await send(await sign(pendingDomainIos), pendingDomainIos)).status,
  ).toBe(400);
  // Cross-origin or spoofed receiptUrl must be rejected with 400 before dispatching.
  const spoofedReceipt = JSON.stringify({
    ...JSON.parse(ios),
    receiptUrl: "https://attacker.example/notifications/receipt",
  });
  expect((await send(await sign(spoofedReceipt), spoofedReceipt)).status).toBe(
    400,
  );
  const partialReceipt = JSON.stringify({
    ...JSON.parse(ios),
    receiptUrl: undefined,
  });
  expect((await send(await sign(partialReceipt), partialReceipt)).status).toBe(
    400,
  );
  expect(requests.filter((x) => !x.endsWith("jwks.json"))).toEqual([]);
});

test("purgeAppReceipts removes relay receipts for a deleted app and reserve refuses deleted apps", async () => {
  const { t, appId, sign, send, body } = await setup();
  expect(await (await send(await sign(body))).json()).toMatchObject({
    status: "accepted",
  });
  expect(
    await t.run((ctx) => ctx.db.query("pushReceipts").collect()),
  ).toHaveLength(1);
  await t.mutation(internal.notifications.relay.purgeAppReceipts, { appId });
  expect(
    await t.run((ctx) => ctx.db.query("pushReceipts").collect()),
  ).toHaveLength(0);
  // Recording a result after a receipt was purged mid-flight must be a clean no-op instead of throwing.
  const reserved = await t.mutation(internal.notifications.relay.reserve, {
    appId,
    site: "https://pulse-prod.convex.site",
    deliveryId: "purged-mid-flight",
    attempt: 1,
    digest: "d0",
  });
  await t.mutation(internal.notifications.relay.purgeAppReceipts, { appId });
  await t.mutation(internal.notifications.relay.record, {
    receipt: reserved.receipt!,
    result: { status: "accepted", code: "fcm", providerId: "msg" },
  });
  await t.run((ctx) => ctx.db.delete("apps", appId));
  const late = await t.mutation(internal.notifications.relay.reserve, {
    appId,
    site: "https://pulse-prod.convex.site",
    deliveryId: "late-after-delete",
    attempt: 1,
    digest: "d1",
  });
  expect(late).toEqual({
    result: { status: "failed", code: "provider_disabled" },
  });
  expect(
    await t.run((ctx) => ctx.db.query("pushReceipts").collect()),
  ).toHaveLength(0);
});
