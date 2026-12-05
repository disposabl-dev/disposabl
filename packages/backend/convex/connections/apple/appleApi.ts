"use node";

import { createPrivateKey, randomBytes } from "node:crypto";
import { ConvexError } from "convex/values";
import { SignJWT } from "jose";
import forge from "node-forge";

export type AppleKey = { issuerId: string; keyId: string; privateKey: string };
export type AppleSigning = { p12: string; password: string; certificateId: string };
export type AppleCredentials = AppleKey & AppleSigning;

type Entity<A = Record<string, unknown>> = { id: string; attributes: A };
type List<A> = { data: Entity<A>[]; links?: { next?: string } };
type AppleRequest = <T>(path: string, body?: object) => Promise<T>;

export function appleApi({ issuerId, keyId, privateKey }: AppleKey): AppleRequest {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(issuerId) || !/^[A-Z0-9]{10}$/.test(keyId)) {
    throw new ConvexError("Enter the issuer ID and key ID from your App Store Connect team key.");
  }
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new ConvexError("Upload the App Store Connect .p8 key.");
  }
  const origin = "https://api.appstoreconnect.apple.com";
  return async <T>(path: string, body?: object): Promise<T> => {
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error("Unexpected Apple URL.");
    const jwt = await new SignJWT().setProtectedHeader({ alg: "ES256", kid: keyId, typ: "JWT" })
      .setIssuer(issuerId).setAudience("appstoreconnect-v1").setIssuedAt().setExpirationTime("5m").sign(key);
    const result = await fetch(url, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!result.ok) throw new ConvexError(`Apple could not complete the request (HTTP ${result.status}). Check access on the team API key.`);
    return result.json() as Promise<T>;
  };
}

async function list<A>(request: AppleRequest, path: string): Promise<Entity<A>[]> {
  const results: Entity<A>[] = [];
  for (let page = 0; path && page < 5; page++) {
    const result: List<A> = await request(path);
    results.push(...result.data);
    path = result.links?.next ?? "";
  }
  if (path) throw new ConvexError("The Apple account returned too many results for this request.");
  return results;
}

export async function createDistributionIdentity(request: AppleRequest): Promise<AppleSigning> {
  const pair = forge.pki.rsa.generateKeyPair(2048);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pair.publicKey;
  csr.setSubject([{ name: "commonName", value: "Disposabl Distribution" }]);
  csr.sign(pair.privateKey, forge.md.sha256.create());
  const result = await request<{ data: Entity<{ certificateContent: string }> }>("/v1/certificates", {
    data: { type: "certificates", attributes: { certificateType: "DISTRIBUTION", csrContent: forge.pki.certificationRequestToPem(csr) } },
  });
  const certificate = forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(result.data.attributes.certificateContent)));
  if (!("n" in certificate.publicKey) || certificate.publicKey.n.compareTo(pair.publicKey.n) !== 0) {
    throw new ConvexError("Apple returned a certificate for a different public key.");
  }
  const password = randomBytes(24).toString("base64url");
  const archive = forge.pkcs12.toPkcs12Asn1(pair.privateKey, certificate, password, { algorithm: "3des" });
  return { p12: forge.util.encode64(forge.asn1.toDer(archive).getBytes()), password, certificateId: result.data.id };
}

export async function verifyAppleAccount(request: AppleRequest) {
  await request("/v1/apps?limit=1");
  await request("/v1/certificates?limit=1");
}

type Profile = {
  profileType: string; profileState: string; expirationDate: string; profileContent: string;
};

export async function prepareAppleStoreApp(request: AppleRequest, bundleId: string, certificateId: string) {
  const byBundle = new URLSearchParams({ "filter[bundleId]": bundleId, limit: "2" });
  const apps = await list<{ bundleId: string }>(request, `/v1/apps?${byBundle}`);
  if (apps.length !== 1 || apps[0].attributes.bundleId !== bundleId) {
    throw new ConvexError("Create an App Store Connect app with this bundle ID before enabling TestFlight.");
  }

  const internal = (await list<{ isInternalGroup: boolean; hasAccessToAllBuilds?: boolean }>(
    request, `/v1/apps/${apps[0].id}/betaGroups?limit=200`,
  )).filter(group => group.attributes.isInternalGroup);
  const internalGroup = internal.length === 1 ? internal[0] : internal.find(group => group.attributes.hasAccessToAllBuilds);
  if (!internalGroup) throw new ConvexError("Create an internal TestFlight group in App Store Connect.");

  const byIdentifier = new URLSearchParams({ "filter[identifier]": bundleId, limit: "100" });
  // Apple's identifier filter can include extensions and other prefix matches.
  const ids = (await list<{ identifier: string; platform: string }>(request, `/v1/bundleIds?${byIdentifier}`))
    .filter(({ attributes }) => attributes.identifier === bundleId &&
      (attributes.platform === "IOS" || attributes.platform === "UNIVERSAL"));
  if (ids.length !== 1) throw new ConvexError("Register a unique iOS bundle ID in Apple Developer.");

  const profiles = await list<Profile>(request, `/v1/bundleIds/${ids[0].id}/profiles?limit=100`);
  const matching = profiles.filter(profile => profile.attributes.profileType === "IOS_APP_STORE" &&
    profile.attributes.profileState === "ACTIVE" && Date.parse(profile.attributes.expirationDate) > Date.now());
  for (const profile of matching) {
    const certificates = await list(request, `/v1/profiles/${profile.id}/certificates?limit=20`);
    if (certificates.some(certificate => certificate.id === certificateId)) {
      return { profile: profile.attributes.profileContent, internalGroupId: internalGroup.id };
    }
  }
  const generated = await request<{ data: Entity<Profile> }>("/v1/profiles", {
    data: {
      type: "profiles",
      attributes: { name: `Disposabl ${bundleId}`, profileType: "IOS_APP_STORE" },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: ids[0].id } },
        certificates: { data: [{ type: "certificates", id: certificateId }] },
      },
    },
  });
  return { profile: generated.data.attributes.profileContent, internalGroupId: internalGroup.id };
}
