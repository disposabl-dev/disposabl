"use node";

import { generateKeyPairSync, randomBytes } from "node:crypto";
import { v } from "convex/values";
import sodium from "libsodium-wrappers";
import forge from "node-forge";
import { internalAction } from "../_generated/server";

function generateAndroidKeystore() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const priv = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  cert.serialNumber = serial.toString("hex");
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 10_000 * 86_400_000);
  const attrs = [{ name: "commonName", value: "Disposabl Upload Key" }];
  cert.setSubject(attrs); cert.setIssuer(attrs); cert.sign(priv, forge.md.sha256.create());
  const password = randomBytes(24).toString("base64url");
  const asn1 = forge.pkcs12.toPkcs12Asn1(priv, [cert], password, { friendlyName: "upload", algorithm: "3des", generateLocalKeyId: true });
  return { keystoreBase64: Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64"), password };
}

export const prepareRepoSecrets = internalAction({
  args: { publicKey: v.string(), deployKey: v.string(), previewDeployKey: v.optional(v.string()) },
  returns: v.array(v.object({ name: v.string(), encryptedValue: v.string() })),
  handler: async (_, { publicKey, deployKey, previewDeployKey }) => {
    await sodium.ready;
    const enc = sodium.base64_variants.ORIGINAL, recipient = sodium.from_base64(publicKey, enc);
    const { keystoreBase64, password } = generateAndroidKeystore();
    const otaPem = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const entries: [string, string][] = [["CONVEX_DEPLOY_KEY", deployKey], ...(previewDeployKey ? ([["CONVEX_DEPLOY_KEY_PREVIEW", previewDeployKey]] as [string, string][]) : []), ["OTA_SIGNING_KEY_PEM", otaPem], ["ANDROID_KEYSTORE_BASE64", keystoreBase64], ["ANDROID_KEYSTORE_PASSWORD", password]];
    return entries.map(([name, value]) => ({ name, encryptedValue: sodium.to_base64(sodium.crypto_box_seal(value, recipient), enc) }));
  },
});
