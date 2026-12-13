"use node";

import { generateKeyPairSync, randomBytes } from "node:crypto";
import forge from "node-forge";

export function createOtaSigningKey() {
  // The starter derives its public verification key from this PEM in CI.
  return generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

export function createAndroidKeystore() {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = forge.pki.privateKeyFromPem(
    pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  );
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(
    pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
  );
  cert.serialNumber = "01" + randomBytes(15).toString("hex");
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date();
  cert.validity.notAfter.setUTCFullYear(cert.validity.notBefore.getUTCFullYear() + 30);
  cert.setSubject([{ name: "commonName", value: "Disposabl Android Release" }]);
  cert.setIssuer(cert.subject.attributes);
  cert.sign(key, forge.md.sha256.create());

  const password = randomBytes(32).toString("base64url");
  const store = forge.pkcs12.toPkcs12Asn1(key, [cert], password, {
    algorithm: "aes256",
    friendlyName: "release",
    count: 100_000,
  });
  return { password, base64: forge.util.encode64(forge.asn1.toDer(store).getBytes()) };
}
