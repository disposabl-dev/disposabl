"use node";

import { createHash, createPrivateKey, randomBytes, X509Certificate } from "node:crypto";
import { ConvexError } from "convex/values";
import forge from "node-forge";
import type { AppleSigning } from "./appleApi";

const applicationExtension = "1.2.840.113635.100.6.1.13";
const intermediateUrl = "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer";

export function createMacosRequest() {
  const pair = forge.pki.rsa.generateKeyPair(2048);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pair.publicKey;
  csr.setSubject([{ name: "commonName", value: "Disposabl Mac Signing" }]);
  csr.sign(pair.privateKey, forge.md.sha256.create());
  return { csr: forge.pki.certificationRequestToPem(csr), key: forge.pki.privateKeyToPem(pair.privateKey) };
}

export function signingTeam(signing: AppleSigning) {
  const archive = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(signing.p12)), signing.password);
  const certBag = forge.pki.oids.certBag;
  const team = archive.getBags({ bagType: certBag })[certBag]
    ?.find(bag => String(bag.cert?.subject.getField("CN")?.value).startsWith("Apple Distribution:"))
    ?.cert?.subject.getField("OU")?.value;
  if (typeof team !== "string" || !/^[A-Z0-9]{10}$/.test(team)) throw new ConvexError("Reconnect your Apple team.");
  return team;
}

export async function acceptMacosCertificate(encoded: string, key: string, team: string) {
  const leaf = new X509Certificate(Buffer.from(encoded, "base64"));
  const certificate = forge.pki.certificateFromAsn1(forge.asn1.fromDer(leaf.raw.toString("binary")));
  const expiresAt = Date.parse(leaf.validTo);
  if (certificate.subject.getField("OU")?.value !== team || leaf.ca ||
      !leaf.checkPrivateKey(createPrivateKey(key)) || !certificate.extensions.some(extension => extension.id === applicationExtension) ||
      Date.parse(leaf.validFrom) > Date.now() || expiresAt <= Date.now()) {
    throw new ConvexError("Upload the matching Developer ID Application certificate from your connected Apple team.");
  }
  const response = await fetch(intermediateUrl, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new ConvexError("Apple’s Developer ID certificate authority is unavailable.");
  const bytes = Buffer.from(await response.arrayBuffer());
  const intermediate = new X509Certificate(bytes);
  if (!leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) {
    throw new ConvexError("Create your Developer ID Application certificate with the G2 certificate authority.");
  }
  const chain = forge.pki.certificateFromAsn1(forge.asn1.fromDer(bytes.toString("binary")));
  const password = randomBytes(24).toString("base64url");
  const archive = forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(key), [certificate, chain], password, { algorithm: "3des" });
  return {
    p12: forge.util.encode64(forge.asn1.toDer(archive).getBytes()), password, expiresAt,
    identity: createHash("sha1").update(leaf.raw).digest("hex").toUpperCase(),
  };
}
