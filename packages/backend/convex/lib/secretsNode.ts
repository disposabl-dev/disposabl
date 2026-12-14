"use node";

import { generateKeyPairSync, randomBytes } from "node:crypto";
import { v } from "convex/values";
import sodium from "libsodium-wrappers";
import forge from "node-forge";
import { internalAction } from "../_generated/server";

function generateOtaKeyPem() {
  const { privateKey } = generateKeyPairSync("ed25519");
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function generateAndroidKeystore() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const priv = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  const pub = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  const cert = forge.pki.createCertificate();
  cert.publicKey = pub;
  const serial = randomBytes(16);
  // X.509 serial numbers must be positive integers (MSB 0, non-zero).
  serial[0] = (serial[0] & 0x7f) | 0x01;
  cert.serialNumber = serial.toString("hex");
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 10000 * 24 * 60 * 60 * 1000);
  const attrs = [{ name: "commonName", value: "Disposabl Upload Key" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(priv, forge.md.sha256.create());

  const password = randomBytes(24).toString("base64url");
  const asn1 = forge.pkcs12.toPkcs12Asn1(priv, [cert], password, {
    friendlyName: "upload",
    algorithm: "3des",
    generateLocalKeyId: true,
  });
  const keystoreBase64 = Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64");
  return { keystoreBase64, password };
}

export const prepareRepoSecrets = internalAction({
  args: {
    publicKey: v.string(),
    deployKey: v.string(),
    previewDeployKey: v.optional(v.string()),
  },
  returns: v.array(v.object({ name: v.string(), encryptedValue: v.string() })),
  handler: async (_, { publicKey, deployKey, previewDeployKey }) => {
    await sodium.ready;
    const encoding = sodium.base64_variants.ORIGINAL;
    const recipient = sodium.from_base64(publicKey, encoding);
    const { keystoreBase64, password } = generateAndroidKeystore();
    const entries: [string, string][] = [
      ["CONVEX_DEPLOY_KEY", deployKey],
      ...(previewDeployKey ? ([["CONVEX_DEPLOY_KEY_PREVIEW", previewDeployKey]] as [string, string][]) : []),
      ["OTA_SIGNING_KEY_PEM", generateOtaKeyPem()],
      ["ANDROID_KEYSTORE_BASE64", keystoreBase64],
      ["ANDROID_KEYSTORE_PASSWORD", password],
    ];
    return entries.map(([name, value]) => ({
      name,
      encryptedValue: sodium.to_base64(sodium.crypto_box_seal(value, recipient), encoding),
    }));
  },
});
