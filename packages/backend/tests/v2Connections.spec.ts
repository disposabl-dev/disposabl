import { generateKeyPairSync, randomBytes } from "node:crypto";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import forge from "node-forge";
import sodium from "libsodium-wrappers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import publishingSchema from "../convex/components/publishing/schema";
import { appSecretScope, sealSecret, unsealSecret } from "../convex/lib/core";
import schema from "../convex/schema";
import { V2_SCOPES } from "../convex/v2/connections/helpers";

const modules = import.meta.glob([
  "../convex/**/*.{ts,js}",
  "!../convex/components/**",
  "!../convex/v2/components/**",
]);
const publishingModules = import.meta.glob("../convex/components/publishing/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockEmpty = { "./_generated/api.js": async () => ({}) };
const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockEmpty);
  t.registerComponent("mcp", defineSchema({}), mockEmpty);
  t.registerComponent("files", defineSchema({}), {
    ...mockEmpty,
    "./lib.ts": async () => ({}),
  });
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return t;
}

function makeCertAndKey(commonName: string, daysValid = 365) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const priv = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  cert.serialNumber = serial.toString("hex");
  cert.validity.notBefore = new Date(Date.now() - 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + daysValid * 86_400_000);
  const attrs = [{ name: "commonName", value: commonName }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(priv, forge.md.sha256.create());
  return { priv, cert };
}

function makeTestP12(commonName: string, password: string, daysValid = 365): string {
  const { priv, cert } = makeCertAndKey(commonName, daysValid);
  const asn1 = forge.pkcs12.toPkcs12Asn1(priv, [cert], password, {
    friendlyName: commonName,
    algorithm: "3des",
  });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64");
}

function makeChainFirstP12(caName: string, leafName: string, password: string): string {
  const ca = makeCertAndKey(caName, 1000);
  const leaf = makeCertAndKey(leafName, 365);
  // Put CA certificate BEFORE leaf certificate so bag order would mislead naive inspection.
  const asn1 = forge.pkcs12.toPkcs12Asn1(leaf.priv, [ca.cert, leaf.cert], password, {
    friendlyName: leafName,
    algorithm: "3des",
  });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64");
}

function makeCertOnlyP12(commonName: string, password: string): string {
  const { cert } = makeCertAndKey(commonName, 365);
  const asn1 = forge.pkcs12.toPkcs12Asn1(null, [cert], password, {
    friendlyName: commonName,
    algorithm: "3des",
  });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64");
}

function jsonResponse(body: unknown, url = "https://api.github.com/", status = 200) {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

describe("v2 connections, appConnections, flows, secrets, and migration", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    const appKeyDer = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64");
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONVEX_OAUTH_CLIENT_ID: "cx-client-id",
      CONVEX_OAUTH_CLIENT_SECRET: "cx-client-secret",
      GITHUB_CLIENT_ID: "gh-client-id",
      GITHUB_CLIENT_SECRET: "gh-client-secret",
      GITHUB_APP_PRIVATE_KEY: appKeyDer,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    })) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.restoreAllMocks();
  });

  test("saves and updates account-wide auth, Apple certs (auto-inspected .p12), and Play credentials safely", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const appleAuthPem =
      "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgTESTKEY1234567890\n-----END PRIVATE KEY-----";
    const savedAuth = await authed.action(api.v2.connections.index.save, {
      appleAuth: {
        teamId: "xp9jvya69j",
        fileName: "AuthKey_AB12CD34EF.p8",
        privateKey: appleAuthPem,
        defaultServicesId: "dev.disposabl.auth",
      },
    });
    expect(savedAuth.appleAuth).toEqual({
      teamId: "XP9JVYA69J",
      keyId: "AB12CD34EF",
      defaultServicesId: "dev.disposabl.auth",
    });

    // Updating defaultServicesId without re-uploading .p8 preserves sealed privateKey.
    const updatedAuth = await authed.action(api.v2.connections.index.save, {
      appleAuth: { defaultServicesId: "dev.disposabl.signin" },
    });
    expect(updatedAuth.appleAuth?.defaultServicesId).toBe("dev.disposabl.signin");

    // Save Google Auth via Google Cloud client_secret JSON.
    const savedGoogle = await authed.action(api.v2.connections.index.save, {
      googleAuth: {
        clientSecretJson: JSON.stringify({
          web: {
            client_id: "1234567890-abc.apps.googleusercontent.com",
            client_secret: "GOCSPX-account-secret-123",
          },
        }),
      },
    });
    expect(savedGoogle.googleAuth).toEqual({ clientId: "1234567890-abc.apps.googleusercontent.com" });

    // Save Apple Store Connect key + real PKCS#12 iOS & macOS certs (auto-parsed by certNode.inspectP12).
    const iosP12 = makeTestP12("Apple Distribution: Yast AI (XP9JVYA69J)", "ios-pass-123", 180);
    const macosP12 = makeTestP12("Developer ID Application: Yast AI (XP9JVYA69J)", "mac-pass-456", 365);

    const ascPem =
      "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgASCKEY9876543210\n-----END PRIVATE KEY-----";
    const savedApple = (
      await authed.action(api.v2.connections.index.save, {
        apple: {
          issuerId: "8ee12938-30bf-4a55-80b9-f920059a90a9",
          keyId: "ASC1234567",
          apiKey: ascPem,
          iosCert: { p12: iosP12, password: "ios-pass-123" },
          macosCert: { p12: macosP12, password: "mac-pass-456" },
        },
      })
    ).apple!;
    expect(savedApple.issuerId).toBe("8ee12938-30bf-4a55-80b9-f920059a90a9");
    expect(savedApple.keyId).toBe("ASC1234567");
    expect(savedApple.iosCert?.sha1).toMatch(/^[0-9A-F]{40}$/);
    expect(savedApple.iosCert?.expiresAt).toBeGreaterThan(Date.now());
    expect(savedApple.macosCert?.identity).toBe("Developer ID Application: Yast AI (XP9JVYA69J)");
    expect(savedApple.macosCert?.expiresAt).toBeGreaterThan(Date.now());

    // Updating only the ASC key preserves both iosCert and macosCert.
    const rotatedAsc = (
      await authed.action(api.v2.connections.index.save, {
        apple: {
          keyId: "NEWKEY9999",
          apiKey:
            "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNEWASCKEY1111111\n-----END PRIVATE KEY-----",
        },
      })
    ).apple!;
    expect(rotatedAsc.keyId).toBe("NEWKEY9999");
    expect(rotatedAsc.iosCert?.sha1).toBe(savedApple.iosCert?.sha1);
    expect(rotatedAsc.macosCert?.identity).toBe("Developer ID Application: Yast AI (XP9JVYA69J)");

    // Expired cert is rejected cleanly.
    const expiredP12 = makeTestP12("Expired Cert", "exp-pass", -5);
    await expect(
      authed.action(api.v2.connections.index.save, {
        apple: { macosCert: { p12: expiredP12, password: "exp-pass" } },
      }),
    ).rejects.toThrow(/expired/i);

    // Wrong .p12 password is rejected cleanly.
    await expect(
      authed.action(api.v2.connections.index.save, {
        apple: { iosCert: { p12: iosP12, password: "wrong-password" } },
      }),
    ).rejects.toThrow(/Could not unlock \.p12/i);

    // Certificate-only .p12 (no private key) is rejected.
    const certOnlyP12 = makeCertOnlyP12("No Private Key Cert", "cert-only-pass");
    await expect(
      authed.action(api.v2.connections.index.save, {
        apple: { iosCert: { p12: certOnlyP12, password: "cert-only-pass" } },
      }),
    ).rejects.toThrow(/No signing private key/i);

    // Bundle with CA cert before leaf cert resolves the leaf signing certificate matching the private key.
    const chainFirstP12 = makeChainFirstP12(
      "Apple Worldwide Developer Relations CA",
      "Developer ID Application: Yast AI (XP9JVYA69J)",
      "chain-pass",
    );
    const chainSaved = await authed.action(api.v2.connections.index.save, {
      apple: { macosCert: { p12: chainFirstP12, password: "chain-pass" } },
    });
    expect(chainSaved.apple?.macosCert?.identity).toBe("Developer ID Application: Yast AI (XP9JVYA69J)");

    // Save Google Play service account.
    const playJson = JSON.stringify({
      type: "service_account",
      client_email: "play@disposabl-production.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nPLAY_TEST_KEY\n-----END PRIVATE KEY-----\n",
    });
    const savedPlay = await authed.action(api.v2.connections.index.save, {
      play: { serviceAccount: playJson },
    });
    expect(savedPlay.play?.clientEmail).toBe("play@disposabl-production.iam.gserviceaccount.com");

    // Public query returns metadata only, never sealed ciphertexts or plaintext secrets.
    const view = await authed.query(api.v2.connections.index.get, {});
    expect(view.appleAuth).toEqual({
      teamId: "XP9JVYA69J",
      keyId: "AB12CD34EF",
      defaultServicesId: "dev.disposabl.signin",
    });
    expect(view.googleAuth).toEqual({ clientId: "1234567890-abc.apps.googleusercontent.com" });
    expect(view.apple?.iosCert?.sha1).toBe(savedApple.iosCert?.sha1);
    expect(view.apple?.macosCert?.identity).toBe("Developer ID Application: Yast AI (XP9JVYA69J)");
    expect(view.play).toEqual({ clientEmail: "play@disposabl-production.iam.gserviceaccount.com" });
    expect(JSON.stringify(view)).not.toContain("GOCSPX-");
    expect(JSON.stringify(view)).not.toContain("PRIVATE KEY");

    // Raw DB row stores ciphertext only.
    const raw = await t.run((ctx) =>
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(raw?.googleAuth?.clientSecret).not.toContain("GOCSPX-");
    expect(raw?.apple?.apiKey).not.toContain("NEWASCKEY");

    // Overlapping iOS and macOS cert uploads merge atomically without overwriting each other.
    const nextIosP12 = makeTestP12("Apple Distribution: Concurrent iOS", "conc-ios", 200);
    const nextMacosP12 = makeTestP12("Developer ID Application: Concurrent macOS", "conc-mac", 300);
    await Promise.all([
      authed.action(api.v2.connections.index.save, {
        apple: { iosCert: { p12: nextIosP12, password: "conc-ios" } },
      }),
      authed.action(api.v2.connections.index.save, {
        apple: { macosCert: { p12: nextMacosP12, password: "conc-mac" } },
      }),
    ]);
    const afterConcurrent = await authed.query(api.v2.connections.index.get, {});
    expect(afterConcurrent.apple?.iosCert?.sha1).toMatch(/^[0-9A-F]{40}$/);
    expect(afterConcurrent.apple?.iosCert?.sha1).not.toBe(savedApple.iosCert?.sha1);
    expect(afterConcurrent.apple?.macosCert?.identity).toBe("Developer ID Application: Concurrent macOS");

    // Disconnecting appleIosCert leaves apple API key and macosCert intact.
    await authed.mutation(api.v2.connections.index.disconnect, { slot: "appleIosCert" });
    const afterCertDisconnect = await authed.query(api.v2.connections.index.get, {});
    expect(afterCertDisconnect.apple?.iosCert).toBeUndefined();
    expect(afterCertDisconnect.apple?.macosCert?.identity).toBe(
      "Developer ID Application: Concurrent macOS",
    );
  });

  test("v2 OAuth startFlow + /webhooks/connections/:provider callback populates v2Connections with replay protection", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.v2.connections.index.startFlow, { provider: "convex" });
    const state = new URL(flow.url).searchParams.get("state")!;
    expect(state).toMatch(/^[\da-f-]{36}$/);

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/oauth/token") {
        return jsonResponse({ access_token: "team:disposabl-v2|secret-tok-123" });
      }
      if (url === "https://api.convex.dev/v1/token_details") {
        return jsonResponse({ type: "teamToken", teamId: 777 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await t.fetch(`/webhooks/connections/convex?code=v2-code&state=${state}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Convex connected");

    // Replay must be rejected.
    const replay = await t.fetch(`/webhooks/connections/convex?code=v2-code&state=${state}`);
    expect(replay.status).toBe(403);

    const v2View = await authed.query(api.v2.connections.index.get, {});
    expect(v2View.convex).toEqual({ teamId: 777, teamSlug: "disposabl-v2" });

    // v1 connections table remains untouched.
    const v1Row = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(v1Row).toBeNull();
  });

  test("syncApp materializes TestFlight, macOS notarization, Play, Android keystore, Auth, IAP, and custom secrets", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const otherAuthed = t.withIdentity({ subject: otherUserId });

    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Disposabl",
        slug: "disposabl",
        platforms: ["web", "ios", "android", "macos"],
        features: ["authentication"],
        githubOwner: "disposabl-dev",
        githubInstallationId: "175452259",
        githubRepoName: "disposabl",
        githubRepositoryId: 1489697568,
        convexProjectId: 3611114,
        convexSiteUrl: "https://patient-giraffe-483.convex.site",
      }),
    );
    const otherAppId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Other",
        slug: "other",
        platforms: ["web"],
        githubOwner: "disposabl-dev",
        githubRepoName: "other",
        githubRepositoryId: 9999,
        convexProjectId: 9999,
      }),
    );

    // Seed account-wide connections in one unified save call.
    const iosP12 = makeTestP12("Apple Distribution: Yast AI (XP9JVYA69J)", "ios-p12-password", 180);
    const macosP12 = makeTestP12("Developer ID Application: Yast AI (XP9JVYA69J)", "macos-p12-password", 365);
    await authed.action(api.v2.connections.index.save, {
      appleAuth: {
        teamId: "XP9JVYA69J",
        keyId: "AUTHKEY123",
        defaultServicesId: "dev.disposabl.default.auth",
        privateKey:
          "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgAPPLEAUTH1234567\n-----END PRIVATE KEY-----",
      },
      googleAuth: {
        clientId: "account-google-id.apps.googleusercontent.com",
        clientSecret: "GOCSPX-account-google-secret",
      },
      apple: {
        issuerId: "8ee12938-30bf-4a55-80b9-f920059a90a9",
        keyId: "ASCKEY1234",
        apiKey:
          "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgASCAPIKEY1234567\n-----END PRIVATE KEY-----",
        iosCert: { p12: iosP12, password: "ios-p12-password" },
        macosCert: { p12: macosP12, password: "macos-p12-password" },
      },
      play: {
        serviceAccount: JSON.stringify({
          type: "service_account",
          client_email: "play@disposabl-production.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----\nPLAYKEY\n-----END PRIVATE KEY-----",
        }),
      },
    });

    // Seed app-level overrides + Android keystore + custom secrets (including CONVEX_DEPLOY_KEY for sync).
    await authed.action(api.v2.connections.index.setApp, {
      appId,
      appleServicesId: "dev.disposabl.app.auth",
      googleAuth: {
        clientId: "app-custom-google-id.apps.googleusercontent.com",
        clientSecret: "GOCSPX-app-custom-secret",
      },
      androidKeystore: {
        alias: "disposabl-upload",
        base64: btoa("fake-android-upload-keystore-bytes-0123456789"),
        password: "keystore-password-123",
      },
      sync: false,
    });
    await authed.action(api.v2.connections.index.setSecret, {
      appId,
      name: "CONVEX_DEPLOY_KEY",
      value: "prod:patient-giraffe-483|tok_secret",
      target: "github",
      sync: false,
    });
    await authed.action(api.v2.connections.index.setSecret, {
      appId,
      name: "OPENROUTER_API_KEY",
      value: "sk-or-v1-test-secret",
      target: "convex",
      sync: false,
    });

    // Verify getApp safe metadata view & ownership isolation.
    const appView = await authed.query(api.v2.connections.index.getApp, { appId });
    expect(appView?.appleAuth).toEqual({
      ready: true,
      servicesId: "dev.disposabl.app.auth",
      usesAccountDefault: false,
    });
    expect(appView?.googleAuth).toEqual({
      ready: true,
      source: "app",
      clientId: "app-custom-google-id.apps.googleusercontent.com",
    });
    expect(appView?.apple).toEqual({
      ready: true,
      testflightReady: true,
      notarizationReady: true,
    });
    expect(appView?.play).toEqual({
      ready: true,
      keystoreAlias: "disposabl-upload",
    });
    expect(appView?.secrets.map((s) => s.name)).toEqual(["CONVEX_DEPLOY_KEY", "OPENROUTER_API_KEY"]);
    expect(await otherAuthed.query(api.v2.connections.index.getApp, { appId })).toBeNull();

    // Verify per-app AAD isolation on custom secrets.
    const rawSecret = await t.query(internal.v2.connections.internal.getAppSecretRaw, {
      userId,
      appId,
      name: "OPENROUTER_API_KEY",
    });
    expect(
      await unsealSecret(userId, V2_SCOPES.appSecret(appId, "OPENROUTER_API_KEY"), rawSecret!.value),
    ).toBe("sk-or-v1-test-secret");
    expect(
      await unsealSecret(userId, V2_SCOPES.appSecret(otherAppId, "OPENROUTER_API_KEY"), rawSecret!.value),
    ).toBeNull();

    // Mock GitHub & Convex endpoints for syncApp.
    await sodium.ready;
    const kp = sodium.crypto_box_keypair();
    const ghPubKey = sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL);

    const ghPuts = new Map<string, string>();
    const ghDeletes: string[] = [];
    const convexEnvChanges: Array<{ name: string; value: string | null }> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/app/installations/175452259")) {
        return jsonResponse({
          id: 175452259,
          app_slug: "disposabl-dev",
          account: { type: "Organization", login: "disposabl-dev" },
        });
      }
      if (url.endsWith("/app/installations/175452259/access_tokens")) {
        return jsonResponse({ token: "ghs_test_inst_token" }, url, 201);
      }
      if (url.endsWith("/repos/disposabl-dev/disposabl/actions/secrets/public-key")) {
        return jsonResponse({ key_id: "key-1", key: ghPubKey });
      }
      const secretMatch = /\/repos\/disposabl-dev\/disposabl\/actions\/secrets\/([A-Z0-9_]+)$/.exec(url);
      if (secretMatch && init?.method?.toUpperCase() === "PUT") {
        const body = JSON.parse(String(init.body)) as { encrypted_value: string };
        const plain = sodium.crypto_box_seal_open(
          sodium.from_base64(body.encrypted_value, sodium.base64_variants.ORIGINAL),
          kp.publicKey,
          kp.privateKey,
        );
        ghPuts.set(secretMatch[1]!, new TextDecoder().decode(plain));
        return new Response(null, { status: 204 });
      }
      if (secretMatch && init?.method?.toUpperCase() === "DELETE") {
        ghDeletes.push(secretMatch[1]!);
        return new Response(null, { status: 204 });
      }
      if (url === "https://patient-giraffe-483.convex.cloud/api/v1/update_environment_variables") {
        const body = JSON.parse(String(init?.body)) as { changes: Array<{ name: string; value: string | null }> };
        convexEnvChanges.push(...body.changes);
        return jsonResponse({});
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    const synced = await authed.action(api.v2.connections.index.syncApp, {
      appId,
      includeIap: true,
    });

    // GitHub secrets include ASC, iOS TestFlight P12, macOS Developer ID P12 + identity, Play SA, Android keystore, and custom CONVEX_DEPLOY_KEY.
    expect(synced.githubSynced.sort()).toEqual([
      "ANDROID_KEYSTORE_BASE64",
      "ANDROID_KEYSTORE_PASSWORD",
      "ANDROID_KEY_ALIAS",
      "APP_STORE_CONNECT_ISSUER_ID",
      "APP_STORE_CONNECT_KEY_ID",
      "APP_STORE_CONNECT_PRIVATE_KEY",
      "CONVEX_DEPLOY_KEY",
      "GOOGLE_PLAY_SERVICE_ACCOUNT",
      "IOS_DISTRIBUTION_P12_BASE64",
      "IOS_DISTRIBUTION_P12_PASSWORD",
      "MACOS_DEVELOPER_ID_P12_BASE64",
      "MACOS_DEVELOPER_ID_P12_PASSWORD",
      "MACOS_SIGNING_IDENTITY",
    ]);
    expect(ghPuts.get("MACOS_SIGNING_IDENTITY")).toBe("Developer ID Application: Yast AI (XP9JVYA69J)");
    expect(ghPuts.get("MACOS_DEVELOPER_ID_P12_PASSWORD")).toBe("macos-p12-password");
    expect(ghPuts.get("IOS_DISTRIBUTION_P12_PASSWORD")).toBe("ios-p12-password");
    expect(ghPuts.get("ANDROID_KEY_ALIAS")).toBe("disposabl-upload");

    // Convex env vars include Apple Auth (with app servicesId), custom Google Auth override, IAP Apple/Play keys, and custom OPENROUTER_API_KEY.
    const cxMap = new Map(convexEnvChanges.map((c) => [c.name, c.value]));
    expect(cxMap.get("AUTH_APPLE_CLIENT_ID")).toBe("dev.disposabl.app.auth");
    expect(cxMap.get("AUTH_APPLE_TEAM_ID")).toBe("XP9JVYA69J");
    expect(cxMap.get("AUTH_GOOGLE_CLIENT_ID")).toBe("app-custom-google-id.apps.googleusercontent.com");
    expect(cxMap.get("AUTH_GOOGLE_CLIENT_SECRET")).toBe("GOCSPX-app-custom-secret");
    expect(cxMap.get("APP_STORE_ISSUER_ID")).toBe("8ee12938-30bf-4a55-80b9-f920059a90a9");
    expect(cxMap.get("GOOGLE_PLAY_SERVICE_ACCOUNT")).toContain("play@disposabl-production");
    expect(cxMap.get("OPENROUTER_API_KEY")).toBe("sk-or-v1-test-secret");

    // Clearing app-level Google override with sync=true falls back cleanly to account Google default!
    convexEnvChanges.length = 0;
    await authed.action(api.v2.connections.index.setApp, {
      appId,
      googleAuth: null,
      sync: true,
    });
    const afterFallback = new Map(convexEnvChanges.map((c) => [c.name, c.value]));
    expect(afterFallback.get("AUTH_GOOGLE_CLIENT_ID")).toBe("account-google-id.apps.googleusercontent.com");
    expect(afterFallback.get("AUTH_GOOGLE_CLIENT_SECRET")).toBe("GOCSPX-account-google-secret");

    // Clearing androidKeystore with sync=true deletes the 3 GitHub Actions keystore secrets.
    ghDeletes.length = 0;
    await authed.action(api.v2.connections.index.setApp, {
      appId,
      androidKeystore: null,
      sync: true,
    });
    expect(ghDeletes.sort()).toEqual([
      "ANDROID_KEYSTORE_BASE64",
      "ANDROID_KEYSTORE_PASSWORD",
      "ANDROID_KEY_ALIAS",
    ]);

    // Explicitly disabled sign-in providers in authSettings are NOT re-enabled by syncApp.
    await t.run((ctx) =>
      ctx.db.patch("apps", appId, {
        authSettings: { appleEnabled: false, googleEnabled: false },
      }),
    );
    convexEnvChanges.length = 0;
    await authed.action(api.v2.connections.index.syncApp, { appId });
    const afterDisabledSync = new Map(convexEnvChanges.map((c) => [c.name, c.value]));
    expect(afterDisabledSync.has("AUTH_APPLE_CLIENT_ID")).toBe(false);
    expect(afterDisabledSync.has("AUTH_GOOGLE_CLIENT_ID")).toBe(false);
    const disabledView = await authed.query(api.v2.connections.index.getApp, { appId });
    expect(disabledView?.appleAuth.ready).toBe(false);
    expect(disabledView?.googleAuth.ready).toBe(false);
  });

  test("backfillUser migrates v1 connections, authSettings, Android keystore, and custom secrets idempotently", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Disposabl",
        slug: "disposabl",
        platforms: ["web", "ios", "android", "macos"],
        features: ["authentication"],
        authSettings: {
          appleEnabled: true,
          appleServicesId: "dev.disposabl.migrated.auth",
          googleEnabled: true,
          googleMode: "custom",
        },
        githubOwner: "disposabl-dev",
        githubRepoName: "disposabl",
        githubRepositoryId: 1489697568,
        convexProjectId: 3611114,
      }),
    );

    const issuerId = "8ee12938-30bf-4a55-80b9-f920059a90a9";
    const playEmail = "play@disposabl-production.iam.gserviceaccount.com";
    const iosP12 = makeTestP12("Apple Distribution: Yast AI", "ios-v1-pass", 200);
    const macosP12 = makeTestP12("Developer ID Application: Yast AI", "mac-v1-pass", 400);

    const sealedApple = await sealSecret(
      userId,
      `apple:${issuerId}`,
      JSON.stringify({
        issuerId,
        keyId: "V1ASCKEY12",
        privateKey: "-----BEGIN PRIVATE KEY-----\nV1_ASC_KEY\n-----END PRIVATE KEY-----",
        p12: iosP12,
        password: "ios-v1-pass",
      }),
    );
    const sealedMacos = await sealSecret(
      userId,
      `apple:${issuerId}:macos`,
      JSON.stringify({
        p12: macosP12,
        password: "mac-v1-pass",
        identity: "Developer ID Application: Yast AI",
      }),
    );
    const sealedPlay = await sealSecret(
      userId,
      `play:${playEmail}`,
      JSON.stringify({
        type: "service_account",
        client_email: playEmail,
        private_key: "-----BEGIN PRIVATE KEY-----\nV1_PLAY_KEY\n-----END PRIVATE KEY-----",
      }),
    );
    const sealedAppleAuth = await sealSecret(
      userId,
      "appleAuth:V1AUTHKEY1",
      "-----BEGIN PRIVATE KEY-----\nV1_SIWA_KEY\n-----END PRIVATE KEY-----",
    );
    const sealedGoogleAuth = await sealSecret(
      userId,
      "googleAuth:v1-acct-google.apps.googleusercontent.com",
      "GOCSPX-v1-acct-secret",
    );

    const sealedSecrets = await Promise.all(
      [
        ["CONVEX_DEPLOY_KEY", "prod:x|y", "github"],
        ["OTA_SIGNING_KEY_PEM", "ota-pem", "github"],
        ["ANDROID_KEYSTORE_BASE64", btoa("v1-android-keystore-bytes-0123456789"), "github"],
        ["ANDROID_KEYSTORE_PASSWORD", "v1-ks-pass", "github"],
        ["ANDROID_KEY_ALIAS", "disposabl-v1", "github"],
        ["AUTH_GOOGLE_CLIENT_ID", "v1-app-google.apps.googleusercontent.com", "convex"],
        ["AUTH_GOOGLE_CLIENT_SECRET", "GOCSPX-v1-app-secret", "convex"],
        ["AUTUMN_SECRET_KEY", "am_sk_live_keep_me", "convex"],
      ].map(async ([name, value, target]) => ({
        userId,
        appId,
        name: name!,
        sealedValue: await sealSecret(userId, appSecretScope(appId, name!), value!),
        target: target as "github" | "convex" | "both",
        fingerprint: "000000000000",
        updatedAt: Date.now(),
      })),
    );

    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        github: { owner: "yast-ai", installationId: "157067399", member: { id: 1, login: "vivek" } },
        convex: { teamId: 540827, teamSlug: "disposabl", sealedAccessToken: "sealed-cx" },
        appleAuth: {
          teamId: "XP9JVYA69J",
          keyId: "V1AUTHKEY1",
          sealedPrivateKey: sealedAppleAuth,
          updatedAt: Date.now(),
        },
        googleAuth: {
          clientId: "v1-acct-google.apps.googleusercontent.com",
          sealedClientSecret: sealedGoogleAuth,
          updatedAt: Date.now(),
        },
        apple: {
          issuerId,
          sealedCredentials: sealedApple,
          macos: { sealedIdentity: sealedMacos, expiresAt: Date.now() + 86_400_000 },
        },
        play: { clientEmail: playEmail, sealedCredentials: sealedPlay },
      });
      for (const row of sealedSecrets) {
        await ctx.db.insert("appSecrets", row);
      }
    });

    const first = await t.action(internal.v2.connections.migrate.backfillUser, { userId });
    expect(first.migratedAccountSlots.sort()).toEqual([
      "apple",
      "appleAuth",
      "convex",
      "github",
      "googleAuth",
      "play",
    ]);
    expect(first.migratedApps).toBe(1);
    expect(first.migratedCustomSecrets).toBe(1);
    expect(first.warnings).toEqual([]);

    const authed = t.withIdentity({ subject: userId });
    const acct = await authed.query(api.v2.connections.index.get, {});
    expect(acct.apple?.keyId).toBe("V1ASCKEY12");
    expect(acct.apple?.iosCert?.sha1).toMatch(/^[0-9A-F]{40}$/);
    expect(acct.apple?.macosCert?.identity).toBe("Developer ID Application: Yast AI");

    const appView = await authed.query(api.v2.connections.index.getApp, { appId });
    expect(appView?.appleAuth.servicesId).toBe("dev.disposabl.migrated.auth");
    expect(appView?.googleAuth).toEqual({
      ready: true,
      source: "app",
      clientId: "v1-app-google.apps.googleusercontent.com",
    });
    expect(appView?.play.keystoreAlias).toBe("disposabl-v1");
    expect(appView?.secrets.map((s) => s.name)).toEqual(["AUTUMN_SECRET_KEY"]);

    // Second run is a clean no-op.
    const second = await t.action(internal.v2.connections.migrate.backfillUser, { userId });
    expect(second).toEqual({
      migratedAccountSlots: [],
      migratedApps: 0,
      migratedCustomSecrets: 0,
      warnings: [],
    });
  });

  test("backfillUser skips leftover custom Google secrets in account mode, reports corrupt certs as warnings, and never overwrites newer v2 saves", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Account Mode App",
        slug: "account-mode-app",
        platforms: ["web"],
        features: ["authentication"],
        authSettings: { googleEnabled: true, googleMode: "account" },
        githubOwner: "acme",
        githubRepoName: "account-mode-app",
        githubRepositoryId: 55,
        convexProjectId: 55,
      }),
    );

    const issuerId = "8ee12938-30bf-4a55-80b9-f920059a90a9";
    const sealedCorruptApple = await sealSecret(
      userId,
      `apple:${issuerId}`,
      JSON.stringify({
        issuerId,
        keyId: "CORRUPTKEY",
        privateKey: "-----BEGIN PRIVATE KEY-----\nASC_KEY\n-----END PRIVATE KEY-----",
        p12: btoa("not-a-valid-pkcs12-bundle-at-all-0123456789"),
        password: "bad-password",
      }),
    );
    const sealedLeftoverId = await sealSecret(
      userId,
      appSecretScope(appId, "AUTH_GOOGLE_CLIENT_ID"),
      "stale-custom-id.apps.googleusercontent.com",
    );
    const sealedLeftoverSecret = await sealSecret(
      userId,
      appSecretScope(appId, "AUTH_GOOGLE_CLIENT_SECRET"),
      "GOCSPX-stale-custom",
    );
    const sealedNewerV2Play = await sealSecret(
      userId,
      V2_SCOPES.play,
      JSON.stringify({
        type: "service_account",
        client_email: "fresh-v2@example.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nFRESH\n-----END PRIVATE KEY-----",
      }),
    );

    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        apple: { issuerId, sealedCredentials: sealedCorruptApple },
        play: {
          clientEmail: "old-v1@example.iam.gserviceaccount.com",
          sealedCredentials: await sealSecret(
            userId,
            "play:old-v1@example.iam.gserviceaccount.com",
            JSON.stringify({
              type: "service_account",
              client_email: "old-v1@example.iam.gserviceaccount.com",
              private_key: "-----BEGIN PRIVATE KEY-----\nOLD\n-----END PRIVATE KEY-----",
            }),
          ),
        },
      });
      // Pre-existing newer v2 Play connection must never be overwritten by backfill.
      await ctx.db.insert("v2Connections", {
        userId,
        play: {
          clientEmail: "fresh-v2@example.iam.gserviceaccount.com",
          serviceAccount: sealedNewerV2Play,
        },
      });
      await ctx.db.insert("appSecrets", {
        userId,
        appId,
        name: "AUTH_GOOGLE_CLIENT_ID",
        sealedValue: sealedLeftoverId,
        target: "convex",
        fingerprint: "000000000000",
        updatedAt: Date.now(),
      });
      await ctx.db.insert("appSecrets", {
        userId,
        appId,
        name: "AUTH_GOOGLE_CLIENT_SECRET",
        sealedValue: sealedLeftoverSecret,
        target: "convex",
        fingerprint: "000000000000",
        updatedAt: Date.now(),
      });
    });

    const result = await t.action(internal.v2.connections.migrate.backfillUser, { userId });
    expect(result.migratedAccountSlots).toEqual(["apple"]);
    expect(result.migratedApps).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/iOS Distribution \.p12/i);

    const authed = t.withIdentity({ subject: userId });
    const acct = await authed.query(api.v2.connections.index.get, {});
    // Corrupt iosCert was left unset rather than fabricated with an all-zero SHA-1.
    expect(acct.apple?.iosCert).toBeUndefined();
    // Newer v2 Play connection remained untouched.
    expect(acct.play?.clientEmail).toBe("fresh-v2@example.iam.gserviceaccount.com");

    // Leftover custom Google secrets were NOT turned into a v2AppConnections.googleAuth override.
    const appConn = await t.query(internal.v2.connections.internal.getApp, { userId, appId });
    expect(appConn).toBeNull();
  });

  test("disconnecting github or convex supersedes active pending and claimed OAuth flows even before a connection row exists", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flowId = await t.mutation(internal.v2.connections.flows.start, {
      userId,
      provider: "convex",
      stateHash: "disconnect-race-hash",
    });
    await t.mutation(internal.v2.connections.flows.claim, {
      provider: "convex",
      stateHash: "disconnect-race-hash",
    });

    // Disconnect before any v2Connections row exists yet.
    await authed.mutation(api.v2.connections.index.disconnect, { slot: "convex" });

    // In-flight callback save must now be rejected.
    await expect(
      t.mutation(internal.v2.connections.flows.save, {
        flowId,
        connection: { convex: { teamId: 99, teamSlug: "race", accessToken: "sealed_tok" } },
      }),
    ).rejects.toThrow("Invalid or expired connection link");

    expect(
      await t.run((ctx) =>
        ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
      ),
    ).toBeNull();
  });

  test("purgeRecords removes v2AppConnections and v2AppSecrets cleanly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Temp App",
        slug: "temp-app",
        platforms: ["web"],
        githubOwner: "acme",
        githubRepoName: "temp-app",
        githubRepositoryId: 42,
        convexProjectId: 42,
      }),
    );

    const authed = t.withIdentity({ subject: userId });
    await authed.action(api.v2.connections.index.setApp, {
      appId,
      appleServicesId: "dev.temp.auth",
      sync: false,
    });
    await authed.action(api.v2.connections.index.setSecret, {
      appId,
      name: "CUSTOM_KEY",
      value: "secret-1",
      target: "convex",
      sync: false,
    });

    await t.mutation(internal.apps.internal.purgeRecords, { userId, appId });
    const [remainingAppConns, remainingSecrets] = await t.run((ctx) =>
      Promise.all([
        ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).collect(),
        ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
      ]),
    );
    expect(remainingAppConns).toEqual([]);
    expect(remainingSecrets).toEqual([]);
  });
});
